//! Only the native process chooses a release, a download URL and an installer.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use semver::Version;
use serde::Serialize;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

const INVALID: Failure =
    Failure("Не удалось подтвердить пакет Pult. Проверьте обновления ещё раз.");
const BUSY: Failure = Failure("Обновление уже выполняется.");
const INSTALL: Failure =
    Failure("Установка не завершена. Проверьте права доступа и свободное место.");
const CHANGED: Failure = Failure("Доступная версия изменилась. Проверьте обновления ещё раз.");

#[cfg(any(target_os = "macos", test))]
mod macos;

#[cfg(windows)]
pub(crate) mod local;
#[cfg(windows)]
pub(crate) mod watch;

#[tauri::command]
pub(crate) fn startup_ready(store: State<'_, Store>) -> Result<()> {
    #[cfg(windows)]
    watch::ready(&store)?;
    #[cfg(not(windows))]
    let _ = store;
    Ok(())
}

fn check_location() -> Result<()> {
    #[cfg(target_os = "macos")]
    macos::check_location()?;
    Ok(())
}

#[derive(Default)]
pub(crate) struct Updates {
    request: Mutex<()>,
    installing: AtomicBool,
}

impl Updates {
    pub fn installing(&self) -> bool {
        self.installing.load(Ordering::Acquire)
    }
}

fn current_version() -> Version {
    let base = env!("CARGO_PKG_VERSION");
    let version = match option_env!("PULT_BETA_BUILD").filter(|s| !s.is_empty()) {
        Some(n) => format!("{base}-beta.{n}"),
        None => base.to_owned(),
    };
    Version::parse(&version).expect("Invalid Pult build version")
}

fn target() -> Result<&'static str> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    match (std::env::consts::OS, std::env::consts::ARCH, bundle_type()) {
        ("windows", "x86_64", Some(BundleType::Nsis)) => Ok("windows-x86_64"),
        ("windows", "x86_64", None) => Ok("windows-x86_64-portable"),
        ("macos", "aarch64", Some(BundleType::App)) => Ok("darwin-aarch64"),
        ("linux", "x86_64", Some(BundleType::Rpm)) => Ok("linux-x86_64"),
        _ => Err(Failure(
            "Для этой сборки Pult обновление доступно только вручную.",
        )),
    }
}

fn package(target: &str, version: &Version) -> Result<String> {
    let release = if version.pre.is_empty() {
        "1".to_string()
    } else {
        let n = version
            .pre
            .strip_prefix("beta.")
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or(INVALID)?;
        format!("0.beta.{n}")
    };
    if !version.build.is_empty() {
        return Err(INVALID);
    }
    match target {
        "windows-x86_64" => Ok("Pult-Setup.exe".into()),
        "windows-x86_64-portable" => Ok("Pult.exe".into()),
        "darwin-aarch64" => Ok("Pult.app.tar.gz".into()),
        "linux-x86_64" => Ok(format!(
            "Pult-{}.{}.{}-{release}.x86_64.rpm",
            version.major, version.minor, version.patch
        )),
        _ => Err(INVALID),
    }
}

fn validate_url(target: &str, version: &str, url: &str) -> Result<String> {
    let file = package(target, &Version::parse(version).map_err(|_| INVALID)?)?;
    let expected = format!("https://github.com/mote4ka/Pult/releases/download/v{version}/{file}");
    if url != expected {
        return Err(INVALID);
    }
    Ok(file)
}

// Tauri verifies the full signature, including this trusted comment, during download.
// Bind the file name too: both Windows packages have the same signed version.
fn signed_file(signature: &str, file: &str, version: &str) -> Result<()> {
    let bytes = STANDARD.decode(signature).map_err(|_| INVALID)?;
    let sig = minisign_verify::Signature::decode(std::str::from_utf8(&bytes).map_err(|_| INVALID)?)
        .map_err(|_| INVALID)?;
    let comment = sig.trusted_comment();
    if !comment.ends_with(&format!("\tfile:{file}\tversion:{version}")) {
        return Err(INVALID);
    }
    Ok(())
}

async fn latest(app: &AppHandle) -> Result<Option<Update>> {
    let target = target()?;
    let current = current_version();
    let update = app
        .updater_builder()
        .target(target)
        .timeout(Duration::from_secs(20))
        .version_comparator(move |_, remote| remote.version.cmp_precedence(&current).is_gt())
        .build()
        .map_err(|_| INVALID)?
        .check()
        .await
        .map_err(|_| {
            Failure(
            "Не удалось проверить обновления. Проверьте подключение к GitHub и повторите попытку.",
        )
        })?;
    if let Some(item) = &update {
        let file = validate_url(target, &item.version, item.download_url.as_str())?;
        signed_file(&item.signature, &file, &item.version)?;
    }
    Ok(update)
}

#[derive(Serialize)]
pub(crate) struct AvailableUpdate {
    version: String,
    blocked: Option<Failure>,
}

#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Option<AvailableUpdate>> {
    let _request = updates.request.try_lock().map_err(|_| BUSY)?;
    Ok(latest(&app).await?.map(|item| AvailableUpdate {
        version: item.version,
        blocked: check_location().err(),
    }))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "stage")]
pub(crate) enum Progress {
    Download { percent: u8 },
    Verify,
    Backup,
    Install,
}

#[tauri::command]
pub(crate) async fn install_update(
    app: AppHandle,
    updates: State<'_, Updates>,
    store: State<'_, Store>,
    expected_version: String,
    progress: Channel<Progress>,
) -> Result<()> {
    if cfg!(debug_assertions) {
        return Err(Failure("Для установки нужна релизная сборка Pult."));
    }
    let _request = updates.request.try_lock().map_err(|_| BUSY)?;
    check_location()?;
    let mut update = latest(&app)
        .await?
        .filter(|u| u.version == expected_version)
        .ok_or(CHANGED)?;
    update.timeout = Some(Duration::from_secs(180));
    let mut received = 0u64;
    let mut last = 0;
    let bytes = update
        .download(
            |size, total| {
                received += size as u64;
                if let Some(length) = total.filter(|n| *n > 0) {
                    let percent = (received.saturating_mul(100) / length).min(100) as u8;
                    if percent > last {
                        last = percent;
                        let _ = progress.send(Progress::Download { percent });
                    }
                }
            },
            || {
                let _ = progress.send(Progress::Verify);
            },
        )
        .await
        .map_err(|err| {
            use tauri_plugin_updater::Error;
            match err {
                Error::Minisign(_)
                | Error::SignedVersionMismatch { .. }
                | Error::MissingSignedVersion => INVALID,
                _ => Failure("Загрузка прервалась. Проверьте подключение и повторите попытку."),
            }
        })?;

    // Keep the cross-process lock until the installer takes over. Closing during a
    // download is safe, closing during a package replacement isn't.
    let db = store.inner().clone();
    updates.installing.store(true, Ordering::Release);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _ = progress.send(Progress::Backup);
        let _idle = db.backup_for_update()?;
        if let Some(dir) = db.file.parent() {
            crate::window_state::flush(&app, dir);
        }
        let _ = progress.send(Progress::Install);
        #[cfg(windows)]
        let _watch = watch::arm(&db, &expected_version)?;
        install(update, bytes)?;
        app.restart()
    })
    .await
    .unwrap_or(Err(INSTALL));
    updates.installing.store(false, Ordering::Release);
    result
}

#[cfg(windows)]
fn install(update: Update, bytes: Vec<u8>) -> Result<()> {
    use std::io::Write;
    if target()? == "windows-x86_64-portable" {
        if !bytes.starts_with(b"MZ") {
            return Err(INVALID);
        }
        let mut file = tempfile::NamedTempFile::new().map_err(|_| INSTALL)?;
        file.write_all(&bytes).map_err(|_| INSTALL)?;
        file.as_file().sync_all().map_err(|_| INSTALL)?;
        self_replace::self_replace(file.into_temp_path()).map_err(|_| INSTALL)
    } else {
        // NSIS exits the current process and relaunches the installed application.
        update.install(bytes).map_err(|_| INSTALL)
    }
}

#[cfg(target_os = "linux")]
fn install(_update: Update, bytes: Vec<u8>) -> Result<()> {
    // Let Fedora's policy agent handle authentication. Never collect a password.
    let dir = tempfile::tempdir().map_err(|_| INSTALL)?;
    let rpm = dir.path().join("Pult.rpm");
    std::fs::write(&rpm, bytes).map_err(|_| INSTALL)?;
    let status = std::process::Command::new("/usr/bin/pkexec")
        .args(["/usr/bin/rpm", "-U"])
        .arg(rpm)
        .status()
        .map_err(|_| INSTALL)?;
    if !status.success() {
        return Err(INSTALL);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn install(update: Update, bytes: Vec<u8>) -> Result<()> {
    update.install(bytes).map_err(macos::install_error)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn install(update: Update, bytes: Vec<u8>) -> Result<()> {
    update.install(bytes).map_err(|_| INSTALL)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn orders_repeated_betas_numerically_and_promotes_stable() {
        let versions = [
            "0.10.1",
            "0.11.0-beta.9",
            "0.11.0-beta.10",
            "0.11.0",
            "0.11.1-beta.1",
        ]
        .map(|v| Version::parse(v).unwrap());
        for pair in versions.windows(2) {
            assert!(pair[1].cmp_precedence(&pair[0]).is_gt());
            assert!(!pair[0].cmp_precedence(&pair[1]).is_gt());
        }
    }

    #[test]
    fn limits_downloads_to_the_selected_target_and_exact_tag() {
        let url = "https://github.com/mote4ka/Pult/releases/download/v0.11.0-beta.45/Pult.exe";
        let portable = "windows-x86_64-portable";
        assert!(validate_url(portable, "0.11.0-beta.45", url).is_ok());
        assert!(validate_url("windows-x86_64", "0.11.0-beta.45", url).is_err());
        assert!(validate_url(portable, "0.11.0-beta.46", url).is_err());
        assert!(validate_url(
            portable,
            "0.11.0-beta.45",
            &url.replace("github.com", "example.org")
        )
        .is_err());
        assert!(validate_url(portable, "0.11.0-beta.45", &format!("{url}?x")).is_err());
    }

    #[test]
    fn checks_the_tauri_cli_trusted_comment_before_download() {
        // Fixture produced by tauri signer sign with an ephemeral test key.
        let signature = concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSbVFa",
            "WUVWM0s4TXVMMUFPbzRaRWhGRld3QlJ4cXR0eFpRbkEyS0FET1I4cHRGemNtOHc4cjVLSllhNmlj",
            "REMxQlhwWWtLTE9PbFpLUTBKY3dqYXAvcnVEV0liREhmQ2dNPQp0cnVzdGVkIGNvbW1lbnQ6IHRp",
            "bWVzdGFtcDoxNzk3Nzg0OTM0CWZpbGU6UHVsdC5leGUJdmVyc2lvbjowLjExLjAtYmV0YS40NQpl",
            "NDZSZlp0VEVtRVV6WUV4V0RONUpRWU1RdzUwN3BiZFpBN2lQZVFXdjRqdXo0YWMwdHVmamNsMnRK",
            "OFdNZU9qbTVsN1ZtK0s2YzFIbHJ3V1pjVXZEZz09Cg==",
        );
        let version = "0.11.0-beta.45";
        signed_file(signature, "Pult.exe", version).unwrap();
        assert!(signed_file(signature, "Pult-Setup.exe", version).is_err());
        assert!(signed_file(signature, "Pult.exe", "0.11.0-beta.46").is_err());
        assert!(signed_file("invalid", "Pult.exe", version).is_err());
    }

    #[test]
    fn rpm_release_matches_the_beta_or_stable_build() {
        let rpm = |v| package("linux-x86_64", &Version::parse(v).unwrap());
        assert_eq!(
            rpm("0.11.0-beta.45").unwrap(),
            "Pult-0.11.0-0.beta.45.x86_64.rpm"
        );
        assert_eq!(rpm("0.11.0").unwrap(), "Pult-0.11.0-1.x86_64.rpm");
        assert!(rpm("0.11.0-rc.2").is_err());
        assert!(rpm("0.11.0+extra").is_err());
    }
}
