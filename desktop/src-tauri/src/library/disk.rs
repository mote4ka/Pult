//! User-picked sources only. Build an immutable preview, never extract into a search path.
use super::*;
use cap_std::{ambient_authority, fs::Dir};
use std::io::Cursor;

const INVALID: Failure = Failure("Выберите папку с навыками или корректный ZIP, TAR или TAR.GZ.");
const LIMIT: Failure = Failure("Слишком большой набор навыков. Выберите отдельную папку.");
const MIB: usize = 1024 * 1024;
const SLOT: usize = github::MAX_PAGE_SIZE + 1;

#[derive(Default)]
struct Input {
    count: usize,
    bytes: usize,
    files: Vec<(String, Vec<u8>)>,
}

fn supported(name: &str) -> bool {
    archive::safe(name)
        && archive::resource(name)
        && name.rsplit('/').next().is_some_and(crate::files::allowed)
}

impl Input {
    fn step(&mut self) -> Result<()> {
        self.count += 1;
        if self.count > 15000 {
            return Err(LIMIT);
        }
        Ok(())
    }

    fn add(&mut self, name: &str, mut reader: impl Read) -> Result<()> {
        if !supported(name) {
            return Ok(());
        }
        let mut bytes = vec![];
        reader
            .by_ref()
            .take((2 * MIB + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        self.bytes += bytes.len();
        if bytes.len() > 2 * MIB || self.bytes > 24 * MIB {
            return Err(LIMIT);
        }
        self.files.push((name.into(), bytes));
        Ok(())
    }

    fn folder(&mut self, dir: &Dir, path: &Path, prefix: &str, depth: usize) -> Result<()> {
        if depth > 24 {
            return Err(LIMIT);
        }
        for item in dir.entries().map_err(|_| INVALID)? {
            self.step()?;
            let entry = item.map_err(|_| INVALID)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let file = format!("{prefix}{name}");
            let full = path.join(&name);
            let ty = entry.file_type().map_err(|_| INVALID)?;
            if ty.is_dir() {
                if matches!(name.as_str(), "node_modules" | "target" | "__MACOSX")
                    || (!archive::safe(&file)
                        && !matches!(
                            file.as_str(),
                            ".codex"
                                | ".agents"
                                | ".claude"
                                | "skills/.curated"
                                | "skills/.experimental"
                        ))
                {
                    continue;
                }
                if plain(&full, true).is_err() {
                    continue;
                }
                let child = dir.open_dir(&name).map_err(|_| INVALID)?;
                self.folder(&child, &full, &format!("{file}/"), depth + 1)?;
            } else if ty.is_file() && supported(&file) && plain(&full, false).is_ok() {
                self.add(&file, dir.open(&name).map_err(|_| INVALID)?)?;
            }
        }
        Ok(())
    }

    fn zip(&mut self, bytes: &[u8]) -> Result<()> {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
        if zip.len() > 15000 {
            return Err(LIMIT);
        }
        for index in 0..zip.len() {
            let item = zip.by_index(index).map_err(|_| INVALID)?;
            if !item.is_file()
                || item
                    .unix_mode()
                    .is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000))
            {
                continue;
            }
            let name = std::str::from_utf8(item.name_raw())
                .map_err(|_| INVALID)?
                .replace('\\', "/");
            self.add(name.trim_start_matches("./"), item)?;
        }
        Ok(())
    }

    fn tar(&mut self, reader: impl Read) -> Result<()> {
        let mut limited = reader.take((64 * MIB + 1) as u64);
        let mut tar = tar::Archive::new(&mut limited);
        for entry in tar.entries().map_err(|_| INVALID)? {
            self.step()?;
            let entry = entry.map_err(|_| INVALID)?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let name = std::str::from_utf8(&entry.path_bytes())
                .map_err(|_| INVALID)?
                .to_owned();
            self.add(name.trim_start_matches("./"), entry)?;
        }
        std::io::copy(&mut limited, &mut std::io::sink()).map_err(|_| INVALID)?;
        if limited.limit() == 0 {
            return Err(LIMIT);
        }
        Ok(())
    }
}

fn preview(path: &Path, folder: bool) -> Result<Preview> {
    plain(path, folder)?;
    let mut input = Input::default();
    if folder {
        let dir = Dir::open_ambient_dir(path, ambient_authority()).map_err(|_| INVALID)?;
        input.folder(&dir, path, "", 0)?;
    } else {
        let mut bytes = vec![];
        fs::File::open(path)
            .map_err(|_| INVALID)?
            .take((32 * MIB + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() > 32 * MIB {
            return Err(LIMIT);
        }
        if bytes.starts_with(b"PK") {
            input.zip(&bytes)?;
        } else if bytes.starts_with(&[0x1f, 0x8b]) {
            input.tar(flate2::read::GzDecoder::new(bytes.as_slice()))?;
        } else {
            input.tar(bytes.as_slice())?;
        }
    }
    input.files.sort_by(|a, b| a.0.cmp(&b.0));
    let snapshot = archive::from_files(input.files, 0).map_err(|e| {
        if e.0 == archive::EMPTY.0 {
            Failure("В выбранной папке или архиве нет подходящих файлов SKILL.md.")
        } else {
            e
        }
    })?;
    let name = if folder {
        path.file_name()
    } else {
        path.file_stem()
    }
    .and_then(|s| s.to_str())
    .unwrap_or("skills");
    let slug: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || "-_".contains(*c))
        .take(20)
        .collect();
    let names = snapshot
        .candidates
        .iter()
        .map(|c| format!("{}\t{}\t{}", c.path, c.name, digest(&c.text)))
        .collect::<Vec<_>>()
        .join("\n");
    let hash = digest(&format!("{name}\n{names}"));
    let repo = package_id(&format!(
        "_local/{}-{}",
        if slug.is_empty() { "skills" } else { &slug },
        &hash[..10]
    ))?;
    Ok(Preview {
        ticket: uuid::Uuid::new_v4().to_string(),
        repo,
        revision: uuid::Uuid::new_v4().to_string(),
        snapshot,
    })
}

#[tauri::command]
pub(crate) async fn preview_disk_skills(
    library: State<'_, Library>,
    folder: bool,
) -> Result<Option<serde_json::Value>> {
    let dialog = rfd::AsyncFileDialog::new();
    let file = if folder {
        dialog.pick_folder().await
    } else {
        dialog
            .add_filter("ZIP, TAR, TAR.GZ", &["zip", "tar", "tgz", "gz"])
            .pick_file()
            .await
    };
    let Some(file) = file else { return Ok(None) };
    let request = library.0.lock().map_err(|_| STORAGE)?[SLOT].start();
    let path = file.path().to_owned();
    let value = tauri::async_runtime::spawn_blocking(move || preview(&path, folder))
        .await
        .map_err(|_| INVALID)??;
    let reply = serde_json::to_value(&value).map_err(|_| STORAGE)?;
    library.0.lock().map_err(|_| STORAGE)?[SLOT].publish(request, value)?;
    Ok(Some(reply))
}
#[cfg(test)]
mod tests {
    use super::*;
    const DOC: &str = "---\nname: sketch\ndescription: Drawing\n---\nRead notes.";
    #[test]
    fn distinct_packs_can_share_the_same_source_filename() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let path = data.join("skills");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("SKILL.md"), DOC).unwrap();
        let one = preview(&path, true).unwrap();
        fs::write(path.join("SKILL.md"), DOC.replace("sketch", "paint")).unwrap();
        let two = preview(&path, true).unwrap();
        assert_ne!(one.repo, two.repo);
        for snapshot in [&one, &two] {
            install(data, snapshot, &["SKILL.md".into()]).unwrap();
        }
        let packs = installed(data).unwrap();
        assert_eq!(packs.len(), 2);
        let first = packs.iter().find(|pack| pack.repo == one.repo).unwrap();
        uninstall(data, &first.repo, &first.revision).unwrap();
        assert_eq!(installed(data).unwrap()[0].skills[0].name, "paint");
    }
    #[test]
    fn folder_is_a_snapshot_and_can_be_installed_offline() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let path = data.join("Мой набор");
        fs::create_dir_all(path.join("references")).unwrap();
        fs::write(path.join("SKILL.md"), DOC).unwrap();
        fs::write(path.join("references/a.md"), "original").unwrap();
        fs::create_dir(path.join(".system")).unwrap();
        fs::write(path.join(".system/SKILL.md"), DOC).unwrap();
        let p = preview(&path, true).unwrap();
        assert_eq!(p.snapshot.candidates.len(), 1);
        assert!(repository(&p.repo).is_err());
        fs::write(path.join("references/a.md"), "changed").unwrap();
        let paths = ["SKILL.md".to_string()];
        install(data, &p, &paths).unwrap();
        assert!(install(data, &p, &paths).is_err());
        let pack = installed(data).unwrap().remove(0);
        let installed_file = root(data, false)
            .unwrap()
            .unwrap()
            .join(key(&pack.repo))
            .join("sketch/references/a.md");
        assert_eq!(fs::read_to_string(installed_file).unwrap(), "original");
        uninstall(data, &pack.repo, &pack.revision).unwrap();
        assert!(path.join("SKILL.md").exists());
    }
    #[test]
    fn zip_keeps_nested_skills_and_never_extracts_relative_paths() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("library.zip");
        let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
        for file in [
            "./pack/sketch/SKILL.md",
            "pack/sketch/assets/id_rsa",
            "pack/sketch/scripts/private.pem",
            r"pack\sketch\scripts\run.py",
            "pack/sketch/refs/../../x.md",
        ] {
            zip.start_file(
                file,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            zip.write_all(DOC.as_bytes()).unwrap();
        }
        fs::write(&path, zip.finish().unwrap().into_inner()).unwrap();
        let p = preview(&path, false).unwrap();
        assert_eq!(p.snapshot.candidates.len(), 1);
        assert_eq!(p.snapshot.candidates[0].files, ["scripts/run.py"]);
        assert_eq!(p.snapshot.resources.len(), 1);
    }
    #[test]
    fn tarball_with_root_skill_and_invalid_sources() {
        use flate2::{write::GzEncoder, Compression};
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("one.tar.gz");
        let mut tar = tar::Builder::new(GzEncoder::new(vec![], Compression::fast()));
        let mut header = tar::Header::new_gnu();
        header.set_size(DOC.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        tar.append_data(&mut header, "SKILL.md", DOC.as_bytes())
            .unwrap();
        fs::write(&path, tar.into_inner().unwrap().finish().unwrap()).unwrap();
        assert_eq!(
            preview(&path, false).unwrap().snapshot.candidates[0].name,
            "sketch"
        );
        fs::write(&path, b"PKgarbage").unwrap();
        assert!(preview(&path, false).is_err());
        assert!(Input::default()
            .add("SKILL.md", std::io::repeat(0))
            .is_err());
        assert!(package_id("_local/../other").is_err());
    }
}
