//! Install the native OpenAI package without running npm or any package scripts.
mod registry;

use super::{process::BINARY, Config};
use crate::chat::Runtime;
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use semver::Version;
use serde::Serialize;
use sha2::{Digest, Sha512};
use std::{
    env::consts::{ARCH, OS},
    fs::{self, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::io::{AsyncWriteExt, BufWriter};

const VERSION: &str = "0.180.0";
const CHANGED: Failure = Failure("Версия Codex CLI изменилась. Проверьте обновления CLI ещё раз.");
const UNKNOWN: Failure =
    Failure("Не удалось определить версию Codex CLI. Проверьте установку клиента.");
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
    integrity: String,
    version: String,
}

// Pin the SHA-512 digests from the npm dist.integrity fields alongside VERSION.
fn package(os: &str, arch: &str) -> Result<Package> {
    let (variant, target, integrity) = match (os, arch) {
        ("windows", "x86_64") => ("win32-x64", "x86_64-pc-windows-msvc",
            "d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q=="),
        ("windows", "aarch64") => ("win32-arm64", "aarch64-pc-windows-msvc",
            "Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw=="),
        ("macos", "aarch64") => ("darwin-arm64", "aarch64-apple-darwin",
            "19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA=="),
        ("macos", "x86_64") => ("darwin-x64", "x86_64-apple-darwin",
            "ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA=="),
        ("linux", "x86_64") => ("linux-x64", "x86_64-unknown-linux-musl",
            "J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg=="),
        ("linux", "aarch64") => ("linux-arm64", "aarch64-unknown-linux-musl",
            "8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA=="),
        _ => return Err(Failure("Для этой системы установите Codex CLI вручную.")),
    };
    Ok(Package {
        variant,
        target,
        integrity: integrity.into(),
        version: VERSION.into(),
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
        "https://registry.npmjs.org/@openai/codex/-/codex-{}-{}.tgz",
        pkg.version, pkg.variant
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

async fn install(
    config: &Config,
    pkg: Package,
    upgrading: Option<&str>,
    report: impl Fn(Progress) + Sync,
) -> Result<()> {
    let target = pkg.version.clone();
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
    if version != target {
        return Err(INVALID);
    }
    if let Some(expected) = upgrading {
        // A system package manager might have changed PATH's binary during download.
        if config.version().await? != expected || !can_upgrade(expected, &target)? {
            return Err(CHANGED);
        }
        activate(config, &bundle)
    } else {
        publish_initial(config, &bundle)
    }
}

fn publish_initial(config: &Config, bundle: &Path) -> Result<()> {
    // A partial install can leave the data directory present but no executable.
    if config.managed.try_exists().map_err(|_| STORAGE)? {
        return activate(config, bundle);
    }
    // A first install remains a fallback to the user's PATH.
    fs::rename(bundle, &config.managed).map_err(|_| STORAGE)
}

fn plain_directory(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    meta.is_dir()
}

// Neither the old binary nor the system installation moves. Only after the
// complete verified bundle is in place can another process observe the switch.
fn activate(config: &Config, bundle: &Path) -> Result<()> {
    fs::create_dir_all(&config.managed).map_err(|_| STORAGE)?;
    if !plain_directory(&config.managed) {
        return Err(STORAGE);
    }
    let previous = config.active_bundle();
    let id = uuid::Uuid::new_v4();
    let dest = config.managed.join(format!("release-{id}"));
    let mut temp = tempfile::NamedTempFile::new_in(&config.managed).map_err(|_| STORAGE)?;
    write!(temp, "{id}").map_err(|_| STORAGE)?;
    temp.as_file().sync_all().map_err(|_| STORAGE)?;
    fs::rename(bundle, &dest).map_err(|_| STORAGE)?;
    if temp.persist(config.managed.join("active")).is_err() {
        let _ = fs::rename(&dest, bundle);
        return Err(STORAGE);
    }
    // Only retire a previous Pult updater bundle with a generated ID.
    // A process still using that bundle may keep it locked on Windows.
    if let Some(old) = previous {
        if plain_directory(&old) {
            let _ = fs::remove_dir_all(old);
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CliUpdate {
    current: String,
    latest: String,
    available: bool,
}

fn can_upgrade(current: &str, latest: &str) -> Result<bool> {
    let current = Version::parse(current).map_err(|_| UNKNOWN)?;
    let latest = Version::parse(latest).map_err(|_| INVALID)?;
    Ok(current.cmp_precedence(&latest).is_lt())
}

fn probe(state: &Store) -> Result<(Config, tempfile::TempDir)> {
    let scratch = tempfile::tempdir().map_err(|_| STORAGE)?;
    let cfg = Config::cli_probe(state.file.parent().ok_or(STORAGE)?, scratch.path())?;
    Ok((cfg, scratch))
}

#[tauri::command]
pub(crate) async fn check_codex_update(state: State<'_, Store>) -> Result<CliUpdate> {
    let (config, _scratch) = probe(&state)?;
    let current = config.version().await.map_err(|_| UNKNOWN)?;
    package(OS, ARCH)?;
    let latest = registry::latest().await?;
    let available = can_upgrade(&current, &latest)?;
    Ok(CliUpdate {
        current,
        latest,
        available,
    })
}

#[tauri::command]
pub(crate) async fn update_codex_cli(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    current: String,
    latest: String,
    progress: Channel<Progress>,
) -> Result<()> {
    let _guard = state.activity(true)?;
    let (config, _scratch) = probe(&state)?;
    if !can_upgrade(&current, &latest)? || config.version().await? != current {
        return Err(CHANGED);
    }
    let pkg = registry::resolve(package(OS, ARCH)?, &latest).await?;
    install(&config, pkg, Some(&current), |event| {
        let _ = progress.send(event);
    })
    .await?;
    runtime.invalidate_cli_accounts();
    Ok(())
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
    install(&config, package(OS, ARCH)?, None, |event| {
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
                assert_eq!(STANDARD.decode(&pkg.integrity).unwrap().len(), 64);
                assert!(digests.insert(pkg.integrity));
            }
        }
        assert!(package("linux", "i686").is_err());
    }

    #[test]
    fn cli_updates_are_strictly_newer_and_handle_prereleases() {
        assert!(can_upgrade("0.99.0", "0.180.0").unwrap());
        assert!(can_upgrade("0.180.0-rc.2", "0.180.0").unwrap());
        assert!(!can_upgrade("0.180.0", "0.180.0").unwrap());
        assert!(!can_upgrade("0.180.0+build", "0.180.0").unwrap());
        assert!(!can_upgrade("0.181.0", "0.180.0").unwrap());
        assert!(can_upgrade("unknown", "0.180.0").is_err());
    }

    #[test]
    fn partial_install_is_repairable_without_overwriting_other_files() {
        let data = tempfile::tempdir().unwrap();
        let config = Config::cli_probe(data.path(), data.path()).unwrap();
        fs::create_dir_all(&config.managed).unwrap();
        let other = config.managed.join("unrelated");
        fs::write(&other, "keep").unwrap();
        let bundle = data.path().join("stage");
        fs::create_dir_all(bundle.join("bin")).unwrap();
        fs::write(bundle.join("bin").join(BINARY), b"verified").unwrap();
        publish_initial(&config, &bundle).unwrap();
        assert_eq!(fs::read_to_string(other).unwrap(), "keep");
        assert!(config
            .active_bundle()
            .unwrap()
            .join("bin")
            .join(BINARY)
            .exists());
    }

    #[test]
    fn failed_activation_does_not_change_the_selected_installation() {
        let data = tempfile::tempdir().unwrap();
        let config = Config::cli_probe(data.path(), data.path()).unwrap();
        let bundle = data.path().join("stage");
        let publish = || {
            fs::create_dir_all(bundle.join("bin")).unwrap();
            fs::write(bundle.join("bin").join(BINARY), b"verified").unwrap();
            activate(&config, &bundle).unwrap();
            config.active_bundle().unwrap()
        };
        let original = publish();
        assert!(activate(&config, &bundle).is_err());
        assert_eq!(config.active_bundle().unwrap(), original);
        assert!(original.join("bin").join(BINARY).exists());
        assert_ne!(original, publish());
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
    #[ignore = "Checks npm signatures and tests an upgrade in an isolated Pult data directory"]
    async fn live_cli_upgrade() {
        let data = tempfile::tempdir().unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let cfg = Config::cli_probe(data.path(), scratch.path()).unwrap();
        let old = cfg.version().await.unwrap();
        let latest = registry::latest().await.unwrap();
        let pkg = registry::resolve(package(OS, ARCH).unwrap(), &latest)
            .await
            .unwrap();
        if can_upgrade(&old, &latest).unwrap() {
            install(&cfg, pkg, Some(&old), |_| {}).await.unwrap();
            let second = Config::cli_probe(data.path(), scratch.path()).unwrap();
            assert_eq!(cfg.version().await.unwrap(), latest);
            assert_eq!(second.version().await.unwrap(), latest);
            println!("Pult CLI switched from {old} to {latest} in two configurations");
        } else {
            assert!(cfg.active_bundle().is_none());
        }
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
        install(
            &config,
            package(OS, ARCH).unwrap(),
            None,
            |event| match event {
                Progress::Download { bytes, .. } if (bytes / MIB).is_multiple_of(32) => {
                    println!("{} MiB", bytes / MIB)
                }
                Progress::Unpack => println!("SHA-512 verified, extracting"),
                Progress::Verify => println!("Checking version"),
                _ => {}
            },
        )
        .await
        .unwrap();
        let path = config.managed.join("bin").join(BINARY);
        assert_eq!(config.version_at(&path).await.unwrap(), VERSION);
        assert!(!config.dir.join("auth.json").exists());
    }
}
