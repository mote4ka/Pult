//! Offline dictation. Only the fixed public model download uses the network.
//! Audio is mono PCM, scoped to one invocation and never written to disk.
use crate::storage::Store;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
use tokio::io::AsyncWriteExt;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";
const SIZE: u64 = 190_085_487;
const HASH: [u8; 32] = [
    0xae, 0x85, 0xe4, 0xa9, 0x35, 0xd7, 0xa5, 0x67, 0xbd, 0x10, 0x2f, 0xe5, 0x5a, 0xfc, 0x16, 0xbb,
    0x59, 0x5b, 0xdb, 0x61, 0x8e, 0x11, 0xb2, 0xfc, 0x75, 0x91, 0xbc, 0x08, 0x12, 0x04, 0x11, 0xbb,
];
const RATE: usize = 16000;
const MAX: usize = RATE * 60;
type Result<T> = std::result::Result<T, &'static str>;
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn model_path(store: &Store) -> PathBuf {
    store.file.with_file_name("whisper-small-q5_1.bin")
}

fn verified_model(path: &Path) -> Result<Vec<u8>> {
    let file = std::fs::File::open(path).map_err(|_| "model")?;
    if file.metadata().map_err(|_| "model")?.len() != SIZE {
        return Err("model");
    }
    let mut bytes = Vec::with_capacity(SIZE as usize);
    file.take(SIZE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "model")?;
    if bytes.len() as u64 != SIZE || Sha256::digest(&bytes)[..] != HASH {
        return Err("model");
    }
    Ok(bytes)
}

#[tauri::command]
pub fn voice_ready(state: State<'_, Store>) -> bool {
    let path = model_path(&state);
    let ready = path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == SIZE);
    if ready {
        // Overlap cold model loading with microphone permission and speech.
        tauri::async_runtime::spawn_blocking(move || {
            let _ = with_model(&path, |_| Ok(()));
            schedule_eviction();
        });
    }
    ready
}

async fn download(path: &Path, progress: impl Fn(u64)) -> Result<()> {
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|_| "download")?
        .get(URL)
        .send()
        .await
        .map_err(|_| "download")?;
    if !response.status().is_success() || response.content_length().is_some_and(|len| len != SIZE) {
        return Err("download");
    }
    let temp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("storage")?).map_err(|_| "storage")?;
    let (file, pending) = temp.into_parts();
    let mut file = tokio::io::BufWriter::new(tokio::fs::File::from_std(file));
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "download")? {
        let old = size * 100 / SIZE;
        size += chunk.len() as u64;
        if size > SIZE {
            return Err("download");
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(|_| "storage")?;
        if size * 100 / SIZE != old {
            progress(size * 100 / SIZE);
        }
    }
    if size != SIZE || hash.finalize()[..] != HASH {
        return Err("download");
    }
    file.flush().await.map_err(|_| "storage")?;
    drop(file);
    pending.persist(path).map_err(|_| "storage")
}

#[tauri::command]
pub async fn download_voice_model(state: State<'_, Store>, progress: Channel<u64>) -> Result<()> {
    let _guard = BUSY.try_lock().map_err(|_| "busy")?;
    let _activity = state.activity(false).map_err(|_| "busy")?;
    download(&model_path(&state), |percent| {
        let _ = progress.send(percent);
    })
    .await
}

struct Model {
    ctx: WhisperContext,
    path: PathBuf,
    modified: std::time::SystemTime,
    used: Instant,
}

// One process-wide encoder. The mutex also serializes warmup and inference.
// Decoder states, prompts and samples never survive an invocation.
static MODEL: Mutex<Option<Model>> = Mutex::new(None);
const IDLE: Duration = Duration::from_secs(90);

fn with_model<T>(path: &Path, work: impl FnOnce(&WhisperContext) -> Result<T>) -> Result<T> {
    let mut slot = MODEL.lock().map_err(|_| "engine")?;
    let metadata = path.symlink_metadata().map_err(|_| "model")?;
    if !metadata.is_file() || metadata.len() != SIZE {
        return Err("model");
    }
    let modified = metadata.modified().map_err(|_| "model")?;
    if !slot
        .as_ref()
        .is_some_and(|m| m.path == path && m.modified == modified)
    {
        let bytes = verified_model(path)?;
        let mut config = WhisperContextParameters::default();
        config.use_gpu(false);
        let ctx =
            WhisperContext::new_from_buffer_with_params(&bytes, config).map_err(|_| "engine")?;
        *slot = Some(Model {
            ctx,
            path: path.into(),
            modified,
            used: Instant::now(),
        });
    }
    let model = slot.as_mut().ok_or("engine")?;
    let result = work(&model.ctx);
    model.used = Instant::now();
    result
}

fn schedule_eviction() {
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(IDLE + Duration::from_secs(2)).await;
        tauri::async_runtime::spawn_blocking(|| {
            if let Ok(mut slot) = MODEL.lock() {
                if slot.as_ref().is_some_and(|m| m.used.elapsed() >= IDLE) {
                    *slot = None;
                }
            }
        });
    });
}

fn samples(pcm: &[u8]) -> Result<Vec<f32>> {
    let (pairs, remainder) = pcm.as_chunks::<2>();
    if !remainder.is_empty() || pairs.len() > MAX {
        return Err("audio");
    }
    let mut audio: Vec<_> = pairs
        .iter()
        .map(|&pair| f32::from(i16::from_le_bytes(pair)) / 32768.0)
        .collect();
    if audio.len() < RATE / 3 {
        return Err("silent");
    }
    // Require several active 20 ms frames, not a single microphone click.
    let frame = RATE / 50;
    let active = |part: &&[f32]| {
        part.iter().map(|v| v * v).sum::<f32>() > 0.002_f32.powi(2) * part.len() as f32
    };
    if audio.chunks(frame).filter(active).take(4).count() < 4 {
        return Err("silent");
    }
    let peak = audio.iter().map(|v| v.abs()).fold(0.0, f32::max);
    if peak < 0.25 {
        let gain = (0.5 / peak).min(8.0);
        for sample in &mut audio {
            *sample *= gain;
        }
    }
    audio.resize(audio.len().max(RATE), 0.);
    Ok(audio)
}

fn recognize(path: &Path, pcm: &[u8], language: &str, preview: bool) -> Result<String> {
    if !matches!(language, "ru" | "en" | "zh" | "auto") {
        return Err("audio");
    }
    let audio = samples(pcm)?;
    with_model(path, |ctx| decode(ctx, &audio, language, preview))
}

fn decode(ctx: &WhisperContext, audio: &[f32], language: &str, preview: bool) -> Result<String> {
    let mut session = ctx.create_state().map_err(|_| "engine")?;
    let strategy = if preview {
        SamplingStrategy::Greedy { best_of: 1 }
    } else {
        SamplingStrategy::BeamSearch {
            beam_size: 2,
            patience: -1.0,
        }
    };
    let mut params = FullParams::new(strategy);
    // Whisper otherwise encodes a full 30 s even for the first two spoken words.
    // 50 encoder positions per second. Keep padding after the last syllable.
    if audio.len() < RATE * 26 {
        let frames = audio.len().div_ceil(RATE / 50);
        let padding = if preview { 64 } else { 128 };
        params.set_audio_ctx((frames + padding).next_multiple_of(32).max(192) as i32);
        params.set_single_segment(true);
        params.set_no_timestamps(true);
    }
    params.set_temperature_inc(0.0);
    params.set_suppress_nst(true);
    params.set_language(Some(language));
    params.set_translate(false);
    params.set_no_context(true);
    params.set_suppress_blank(true);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_n_threads(std::thread::available_parallelism().map_or(2, |v| v.get().min(4)) as i32);
    session.full(params, audio).map_err(|_| "engine")?;
    let mut result = String::new();
    for segment in session.as_iter() {
        let words = segment.to_str_lossy().map_err(|_| "engine")?;
        if !result.is_empty() {
            result.push(' ');
        }
        result.push_str(words.trim());
    }
    if result.trim().is_empty() {
        return Err("silent");
    }
    Ok(result)
}

#[tauri::command]
pub async fn transcribe_voice(
    state: State<'_, Store>,
    audio: String,
    language: String,
    preview: Option<bool>,
) -> Result<String> {
    if audio.len() > MAX * 2 * 4 / 3 {
        return Err("audio");
    }
    let preview = preview.unwrap_or(false);
    let _guard = if preview {
        BUSY.try_lock().map_err(|_| "busy")?
    } else {
        BUSY.lock().await
    };
    let _activity = state.activity(false).map_err(|_| "busy")?;
    let path = model_path(&state);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let pcm = STANDARD.decode(audio).map_err(|_| "audio")?;
        recognize(&path, &pcm, &language, preview)
    })
    .await
    .map_err(|_| "engine")?;
    schedule_eviction();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_and_silent_audio_before_loading_an_engine() {
        for bytes in [
            vec![],
            vec![0; RATE * 2],
            vec![1; RATE + 1],
            vec![1; MAX * 2 + 2],
        ] {
            assert!(samples(&bytes).is_err());
        }
        let mut click = vec![0; RATE * 2];
        click[123] = 100;
        assert_eq!(samples(&click), Err("silent"));
        let bytes = [0, 64].repeat(RATE / 2);
        let audio = samples(&bytes).unwrap();
        assert_eq!(audio.len(), RATE);
        assert_eq!(audio[0], 0.5);
        assert_eq!(audio[RATE - 1], 0.);
        assert_eq!(
            recognize(Path::new("unused"), &bytes, "invalid", false),
            Err("audio")
        );
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.bin");
        std::fs::write(&path, b"incomplete").unwrap();
        assert_eq!(recognize(&path, &bytes, "ru", false), Err("model"));
    }

    #[tokio::test]
    #[ignore = "Downloads Whisper into a temporary directory. Set PULT_TEST_VOICE_PCM to a synthetic 16 kHz mono Russian s16le clip"]
    async fn russian_dictation_smoke() {
        let audio = std::fs::read(std::env::var_os("PULT_TEST_VOICE_PCM").unwrap()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = match std::env::var_os("PULT_TEST_WHISPER_MODEL") {
            Some(path) => PathBuf::from(path),
            None => {
                let path = dir.path().join("model.bin");
                download(&path, |_| {}).await.unwrap();
                path
            }
        };
        let start = std::time::Instant::now();
        let output = recognize(&path, &audio, "ru", false).unwrap();
        eprintln!(
            "Cold recognition: {:?}, {} ms audio",
            start.elapsed(),
            audio.len() / 32
        );
        eprintln!("Test transcription: {output}");
        let start = Instant::now();
        let partial =
            recognize(&path, &audio[..audio.len().min(2 * RATE * 2)], "ru", true).unwrap();
        eprintln!("First preview: {:?}, {partial}", start.elapsed());
        let start = Instant::now();
        let warm = recognize(&path, &audio, "ru", false).unwrap();
        eprintln!("Warm recognition: {:?}, {warm}", start.elapsed());
        assert!(output.to_lowercase().contains("привет"));
    }
}
