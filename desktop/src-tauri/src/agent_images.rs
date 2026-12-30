//! Immutable, local snapshots. Neither Markdown nor a webview can request a file by path.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{
    codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits,
};
use rusqlite::params;
use std::io::Cursor;

pub(crate) const CREATE: &str = "
    CREATE TABLE IF NOT EXISTS agent_images (
        id TEXT PRIMARY KEY,
        turn INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        delivery TEXT,
        thumbnail BLOB NOT NULL,
        preview BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_images_turn ON agent_images(turn);";
pub(crate) const MAX_BYTES: usize = 12 * 1024 * 1024;
pub(crate) const INVALID: Failure =
    Failure("Use a readable PNG, JPEG or WebP under 12 MiB and 24 megapixels.");
const UNAVAILABLE: Failure = Failure("Image preview unavailable.");

pub(crate) fn generated(result: &str) -> Result<Vec<u8>> {
    let encoded = result
        .strip_prefix("data:image/png;base64,")
        .or_else(|| result.strip_prefix("data:image/jpeg;base64,"))
        .or_else(|| result.strip_prefix("data:image/webp;base64,"))
        .unwrap_or(result);
    if encoded.is_empty() || encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    STANDARD.decode(encoded).map_err(|_| INVALID)
}

// Codex can return only savedPath and fileId. Only the per-thread generation
// directory under this profile is trusted, never an arbitrary path from an item.
pub(crate) fn saved(home: &std::path::Path, thread: &str, path: &str) -> Option<Vec<u8>> {
    use cap_std::{ambient_authority, fs::Dir};
    use std::{io::Read, path::Path};
    uuid::Uuid::parse_str(thread).ok()?;
    let path = Path::new(path);
    let name = path
        .file_name()?
        .to_str()
        .filter(|s| crate::files::allowed(s))?;
    if path != home.join("generated_images").join(thread).join(name)
        || !matches!(
            path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
            "png" | "webp" | "jpg" | "jpeg"
        )
    {
        return None;
    }
    let mut folder = Dir::open_ambient_dir(home, ambient_authority()).ok()?;
    for component in ["generated_images", thread] {
        if !folder.symlink_metadata(component).ok()?.is_dir() {
            return None;
        }
        folder = folder.open_dir(component).ok()?;
    }
    let meta = folder.symlink_metadata(name).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return None;
    }
    let mut bytes = vec![];
    folder
        .open(name)
        .ok()?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= MAX_BYTES).then_some(bytes)
}

fn jpeg(image: &DynamicImage, side: u32, quality: u8) -> Result<Vec<u8>> {
    let rgb = if image.width().max(image.height()) > side {
        image.thumbnail(side, side).into_rgb8()
    } else {
        image.to_rgb8()
    };
    let mut output = Vec::new();
    JpegEncoder::new_with_quality(&mut output, quality)
        .encode_image(&rgb)
        .map_err(|_| INVALID)?;
    Ok(output)
}

fn render(bytes: &[u8], delivery: bool) -> Result<(Vec<u8>, Vec<u8>)> {
    if bytes.len() > MAX_BYTES {
        return Err(INVALID);
    }
    let format = image::guess_format(bytes).map_err(|_| INVALID)?;
    if !matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP
    ) {
        return Err(INVALID);
    }
    let reader = || ImageReader::with_format(Cursor::new(bytes), format);
    let (w, h) = reader().into_dimensions().map_err(|_| INVALID)?;
    if w == 0 || h == 0 || w.max(h) > 16384 || u64::from(w) * u64::from(h) > 24_000_000 {
        return Err(INVALID);
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(160 * 1024 * 1024);
    let mut reader = reader();
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| INVALID)?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| INVALID)?;
    img.apply_orientation(orientation);
    // Deliveries stay local. Keep the validated source at its original resolution,
    // with its color profile and transparency. Only the thumbnail is flattened.
    if delivery && img.width().max(img.height()) > 480 {
        img = img.thumbnail(480, 480);
    }
    if img.color().has_alpha() {
        let mut pixels = img.into_rgba8();
        for p in pixels.pixels_mut() {
            let alpha = u16::from(p[3]);
            for c in &mut p.0[..3] {
                *c = ((u16::from(*c) * alpha + 127) / 255 + 255 - alpha) as u8;
            }
        }
        img = DynamicImage::ImageRgba8(pixels);
    }
    if delivery {
        return Ok((jpeg(&img, 480, 90)?, bytes.to_vec()));
    }
    let thumb = jpeg(&img, 240, 82)?;
    let mut preview = jpeg(&img, 2048, 90)?;
    if preview.len() > 2 * 1024 * 1024 {
        preview = jpeg(&img, 1280, 82)?;
    }
    Ok((thumb, preview))
}

fn data_url(bytes: &[u8]) -> Result<String> {
    let mime = match image::guess_format(bytes) {
        Ok(ImageFormat::Jpeg) => "image/jpeg",
        Ok(ImageFormat::Png) => "image/png",
        Ok(ImageFormat::WebP) => "image/webp",
        _ => return Err(UNAVAILABLE),
    };
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

pub(crate) async fn save(
    target: (Store, String),
    bytes: Vec<u8>,
    to_model: bool,
    delivery: Option<String>,
) -> Result<(String, Option<String>)> {
    // Limit expensive decodes across concurrent chats, even when the caller cancels.
    static DECODE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = DECODE.acquire().await.map_err(|_| UNAVAILABLE)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let (db, operation) = target;
        let (thumb, preview) = render(&bytes, delivery.is_some() && !to_model)?;
        let key = uuid::Uuid::new_v4().to_string();
        let written = db.open()?.execute(
            "INSERT INTO agent_images(id,turn,thumbnail,preview,delivery)
             SELECT ?1,o.turn_id,?2,?3,?5 FROM operations o JOIN turns t ON t.id=o.turn_id
             WHERE o.id=?4 AND t.state='stopped' AND t.error='Запрос был прерван.'
             AND (SELECT COUNT(*) FROM agent_images WHERE turn=o.turn_id) < 40",
            params![key, thumb, preview, operation, delivery],
        )?;
        if written != 1 {
            return Err(UNAVAILABLE);
        }
        Ok((key, to_model.then(|| data_url(&preview)).transpose()?))
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

fn lookup(db: &Store, id: &str, large: bool) -> Result<String> {
    uuid::Uuid::parse_str(id).map_err(|_| UNAVAILABLE)?;
    let conn = rusqlite::Connection::open_with_flags(
        &db.file,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let sql = if large {
        "SELECT preview FROM agent_images WHERE id=?1"
    } else {
        "SELECT thumbnail FROM agent_images WHERE id=?1"
    };
    let bytes: Vec<u8> = conn.query_row(sql, [id], |r| r.get(0))?;
    data_url(&bytes)
}

#[tauri::command]
pub(crate) async fn agent_image(
    state: tauri::State<'_, Store>,
    id: String,
    large: bool,
) -> Result<String> {
    crate::worker(state, move |db| lookup(&db, &id, large)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_generation_stays_under_its_own_thread() {
        let tmp = tempfile::tempdir().unwrap();
        let thread = uuid::Uuid::new_v4().to_string();
        let dir = tmp.path().join("generated_images").join(&thread);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.png");
        DynamicImage::new_rgba8(4, 4).save(&path).unwrap();
        let bytes = saved(tmp.path(), &thread, path.to_str().unwrap()).unwrap();
        let (_, preview) = render(&bytes, false).unwrap();
        assert!(
            image::load_from_memory(&preview)
                .unwrap()
                .to_rgb8()
                .get_pixel(0, 0)[0]
                > 245
        );
        assert!(saved(
            tmp.path(),
            &uuid::Uuid::new_v4().to_string(),
            path.to_str().unwrap()
        )
        .is_none());
        assert!(saved(tmp.path(), &thread, "other.png").is_none());
    }

    #[test]
    fn deliveries_keep_the_original_bytes_but_model_views_stay_bounded() {
        for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::WebP] {
            let mut source = Cursor::new(Vec::new());
            let image = if format == ImageFormat::Jpeg {
                DynamicImage::new_rgb8(2400, 40)
            } else {
                DynamicImage::new_rgba8(2400, 40)
            };
            image.write_to(&mut source, format).unwrap();
            let bytes = source.into_inner();
            let (thumb, full) = render(&bytes, true).unwrap();
            assert_eq!(bytes, full);
            assert_eq!(image::load_from_memory(&thumb).unwrap().width(), 480);
            assert!(data_url(&full)
                .unwrap()
                .starts_with(&format!("data:{};base64,", format.to_mime_type())));
            let (_, view) = render(&bytes, false).unwrap();
            assert_eq!(image::load_from_memory(&view).unwrap().width(), 2048);
            assert!(data_url(&view)
                .unwrap()
                .starts_with("data:image/jpeg;base64,"));
        }
    }

    #[test]
    fn rejects_markup_malformed_and_oversized_images() {
        assert!(generated("file:///tmp/x.png").is_err());
        assert!(render(b"<svg></svg>", true).is_err());
        assert!(render(b"\x89PNG\r\n\x1a\n", true).is_err());
        assert!(render(&vec![0; MAX_BYTES + 1], true).is_err());
        let img = DynamicImage::new_rgb8(300, 150);
        let (small, big) = render(&jpeg(&img, 300, 80).unwrap(), false).unwrap();
        assert_eq!(image::load_from_memory(&small).unwrap().width(), 240);
        assert_eq!(image::load_from_memory(&big).unwrap().width(), 300);
    }
}
