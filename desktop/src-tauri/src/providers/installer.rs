//! Install the native OpenAI package without running npm or any package scripts.
use super::{process::BINARY, Config};
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use serde::Serialize;
use sha2::{Digest, Sha512};
use std::{
    env::consts::{ARCH, OS},
    fs::{self, File},
    io::{Read, Seek},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::io::{AsyncWriteExt, BufWriter};

const VERSION: &str = "0.179.0";
const MIB: u64 = 1 << 20;
const LIMIT: u64 = 256 * MIB;
const NETWORK: Failure = Failure("Не удалось скачать Codex CLI. Проверьте подключение к registry.npmjs.org и попробуйте ещё раз.");
const INVALID: Failure = Failure("Пакет Codex CLI не прошёл проверку. Скачайте его ещё раз.");
const STORAGE: Failure = Failure(
    "Не удалось сохранить Codex CLI. Проверьте свободное место и доступ к папке данных Pult.",
);
const RUN: Failure =
    Failure("Не удалось запустить скачанный Codex CLI. Попробуйте установить его вручную.");

struct Package {
    variant: &'static str,
    target: &'static str,
    integrity: &'static str,
}

// Pin the SHA-512 digests from the npm dist.integrity fields alongside VERSION.
fn package(os: &str, arch: &str) -> Result<Package> {
    let (variant, target, integrity) = match (os, arch) {
        ("windows", "x86_64") => ("win32-x64", "x86_64-pc-windows-msvc",
            "+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg=="),
        ("windows", "aarch64") => ("win32-arm64", "aarch64-pc-windows-msvc",
            "qD1noukqopmXQG7PXztLkEGFQGVZGck+AsR5wOgyzHL3nmSHzTkD58IEh1eFwHCOuj4fYcTdLDno6lqc1d51hQ=="),
        ("macos", "aarch64") => ("darwin-arm64", "aarch64-apple-darwin",
            "JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg=="),
        ("macos", "x86_64") => ("darwin-x64", "x86_64-apple-darwin",
            "k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ=="),
        ("linux", "x86_64") => ("linux-x64", "x86_64-unknown-linux-musl",
            "4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA=="),
        ("linux", "aarch64") => ("linux-arm64", "aarch64-unknown-linux-musl",
            "lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg=="),
        _ => return Err(Failure("Для этой системы установите Codex CLI вручную.")),
    };
    Ok(Package {
        variant,
        target,
        integrity,
    })
}

#[derive(Serialize)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub(crate) enum Progress {
    Download { bytes: u64, total: Option<u64> },
    Unpack,
    Verify,
}

async fn download(pkg: &Package, dir: &Path, report: &impl Fn(Progress)) -> Result<File> {
    let url = format!(
        "https://registry.npmjs.org/@openai/codex/-/codex-{VERSION}-{}.tgz",
        pkg.variant
    );
    let mut response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|_| NETWORK)?
        .get(url)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    let total = response.content_length();
    if total.is_some_and(|size| size == 0 || size > LIMIT) {
        return Err(INVALID);
    }
    let file = tempfile::tempfile_in(dir).map_err(|_| STORAGE)?;
    let mut out = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    let mut hasher = Sha512::new();
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        let next = bytes + chunk.len() as u64;
        if next > LIMIT {
            return Err(INVALID);
        }
        hasher.update(&chunk);
        out.write_all(&chunk).await.map_err(|_| STORAGE)?;
        if next / MIB > bytes / MIB {
            report(Progress::Download { bytes: next, total });
        }
        bytes = next;
    }
    if STANDARD.encode(hasher.finalize()) != pkg.integrity {
        return Err(INVALID);
    }
    out.flush().await.map_err(|_| STORAGE)?;
    Ok(out.into_inner().into_std().await)
}

fn unpack(mut file: File, pkg: &Package, dir: &Path) -> Result<PathBuf> {
    file.rewind().map_err(|_| STORAGE)?;
    let mut archive = tar::Archive::new(GzDecoder::new(file).take(768 * MIB));
    let root = Path::new("package/vendor").join(pkg.target);
    for entry in archive.entries().map_err(|_| INVALID)? {
        let mut entry = entry.map_err(|_| INVALID)?;
        if !entry.path().map_err(|_| INVALID)?.starts_with(&root) {
            continue;
        }
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) || !entry.unpack_in(dir).map_err(|_| STORAGE)? {
            return Err(INVALID);
        }
    }
    let bundle = dir.join(root);
    let binary = bundle.join("bin").join(BINARY);
    if !binary.is_file() {
        return Err(INVALID);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(binary, fs::Permissions::from_mode(0o755)).map_err(|_| STORAGE)?;
    }
    Ok(bundle)
}

async fn install(config: &Config, report: impl Fn(Progress) + Sync) -> Result<()> {
    let pkg = package(OS, ARCH)?;
    let parent = config.managed.parent().ok_or(STORAGE)?;
    let stage = tempfile::tempdir_in(parent).map_err(|_| STORAGE)?;
    let file = download(&pkg, stage.path(), &report).await?;
    report(Progress::Unpack);
    let staging_dir = stage.path().to_owned();
    let bundle = tauri::async_runtime::spawn_blocking(move || unpack(file, &pkg, &staging_dir))
        .await
        .map_err(|_| INVALID)??;
    report(Progress::Verify);
    let bin = bundle.join("bin").join(BINARY);
    let version = tokio::time::timeout(Duration::from_secs(30), config.version_at(&bin))
        .await
        .map_err(|_| RUN)?
        .map_err(|_| RUN)?;
    if version != VERSION {
        return Err(INVALID);
    }
    // Publish the complete bundle in a single rename on the same filesystem.
    fs::rename(bundle, &config.managed).map_err(|_| STORAGE)
}

#[tauri::command]
pub(crate) async fn install_codex_cli(
    state: State<'_, Store>,
    project: String,
    profile: String,
    progress: Channel<Progress>,
) -> Result<()> {
    let _guard = state.activity(true)?;
    let config = state.login_config(&project, &profile)?;
    if config.installed() {
        return Ok(());
    }
    install(&config, |event| {
        let _ = progress.send(event);
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Profile;

    #[test]
    fn only_known_platforms_have_pinned_digests() {
        let mut digests = std::collections::HashSet::new();
        for os in ["windows", "linux", "macos"] {
            for arch in ["x86_64", "aarch64"] {
                let pkg = package(os, arch).unwrap();
                assert!(pkg.target.starts_with(arch));
                assert_eq!(STANDARD.decode(pkg.integrity).unwrap().len(), 64);
                assert!(digests.insert(pkg.integrity));
            }
        }
        assert!(package("linux", "i686").is_err());
    }

    fn archive(entry: &str, kind: tar::EntryType) -> File {
        let file = tempfile::tempfile().unwrap();
        let writer = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(writer);
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(kind);
        header.set_size(1);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, entry, &[42u8][..])
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn extracts_the_selected_bundle_and_rejects_links_and_missing_binaries() {
        let pkg = package("windows", "x86_64").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let entry = format!("package/vendor/{}/bin/{BINARY}", pkg.target);
        for (path, kind) in [
            ("package/other", tar::EntryType::Regular),
            (&entry[..], tar::EntryType::Symlink),
            (&entry[..], tar::EntryType::Link),
        ] {
            assert!(unpack(archive(path, kind), &pkg, dir.path()).is_err());
        }
        let bundle = unpack(archive(&entry, tar::EntryType::Regular), &pkg, dir.path()).unwrap();
        assert_eq!(fs::read(bundle.join("bin").join(BINARY)).unwrap(), [42]);
    }

    #[tokio::test]
    #[ignore = "Downloads the official Codex package and checks --version in a temporary directory"]
    async fn live_cli_install() {
        let data = tempfile::tempdir().unwrap();
        let p = Profile {
            id: uuid::Uuid::new_v4().to_string(),
            provider: "codex".into(),
            name: "Test".into(),
            enabled: true,
            event_kind: None,
            event_date: None,
        };
        let config = Config::new(&p, data.path()).unwrap();
        install(&config, |event| match event {
            Progress::Download { bytes, .. } if (bytes / MIB).is_multiple_of(32) => {
                println!("{} MiB", bytes / MIB)
            }
            Progress::Unpack => println!("SHA-512 verified, extracting"),
            Progress::Verify => println!("Checking version"),
            _ => {}
        })
        .await
        .unwrap();
        let path = config.managed.join("bin").join(BINARY);
        assert_eq!(config.version_at(&path).await.unwrap(), VERSION);
        assert!(!config.dir.join("auth.json").exists());
    }
}
