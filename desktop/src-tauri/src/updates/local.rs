//! Windows developer builds. The WebView receives a receipt, never supplies a path.
use super::{current_version, target, Updates, BUSY, CHANGED, INSTALL, INVALID};
use crate::{
    domain::{Failure, Result},
    language::label,
    storage::Store,
};
use rfd::{AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use semver::Version;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::{
    fs::File,
    io::Read,
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Mutex},
};
use tauri::{AppHandle, State};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, FILE_SHARE_READ, VS_FIXEDFILEINFO,
};

#[derive(Default)]
pub(crate) struct Selection(Mutex<Option<(PathBuf, Receipt)>>);

#[derive(Clone, Serialize, PartialEq, Eq)]
pub(crate) struct Receipt {
    name: String,
    version: String,
    sha256: String,
    installer: bool,
}

pub(super) fn version(path: &Path) -> Result<Version> {
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let root = [b'\\' as u16, 0];
    let mut handle = 0;
    // All buffers stay alive until the fixed-size root resource has been copied.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), &mut handle);
        if !(1..=1_048_576).contains(&size) {
            return Err(INVALID);
        }
        let mut data = vec![0u8; size as usize];
        let mut info = std::ptr::null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0
            || VerQueryValueW(data.as_ptr().cast(), root.as_ptr(), &mut info, &mut len) == 0
            || info.is_null()
            || len < std::mem::size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return Err(INVALID);
        }
        let fixed = info.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        if fixed.dwSignature != 0xfeef04bd {
            return Err(INVALID);
        }
        Ok(Version::new(
            (fixed.dwFileVersionMS >> 16).into(),
            (fixed.dwFileVersionMS & 0xffff).into(),
            (fixed.dwFileVersionLS >> 16).into(),
        ))
    }
}

fn matches_package(name: &str, build: &Version, installed: bool, bytes: &[u8]) -> bool {
    let contains = |s: &[u8]| bytes.windows(s.len()).any(|part| part == s);
    let valid = if installed {
        name == format!("Pult_{build}_x64-setup.exe") && contains(b"NullsoftInst")
    } else {
        matches!(name, "pult-desktop.exe" | "Pult.exe")
            && contains(b"__TAURI_BUNDLE_TYPE_VAR_UNK")
            && contains(b"app.pult.desktop")
    };
    valid && bytes.starts_with(b"MZ")
}

fn validate(name: &str, build: &Version, installed: bool, bytes: &[u8]) -> Result<()> {
    if build <= &current_version() || !matches_package(name, build, installed, bytes) {
        return Err(Failure(
            "Выберите более новую локальную сборку Pult для своего способа установки.",
        ));
    }
    Ok(())
}

fn inspect(path: &Path) -> Result<(File, Receipt)> {
    let mut file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .map_err(|_| INVALID)?;
    let meta = file.metadata().map_err(|_| INVALID)?;
    if !meta.is_file() || !(1024..=128 * 1024 * 1024).contains(&meta.len()) {
        return Err(INVALID);
    }
    let installed = match target()? {
        "windows-x86_64" => true,
        "windows-x86_64-portable" => false,
        _ => return Err(INVALID),
    };
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
    let build = version(path)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.read_to_end(&mut bytes).map_err(|_| INVALID)?;
    validate(name, &build, installed, &bytes)?;
    let mut sha256 = String::with_capacity(64);
    for byte in Sha256::digest(&bytes) {
        write!(sha256, "{byte:02x}").expect("write to string");
    }
    let receipt = Receipt {
        name: name.into(),
        version: build.to_string(),
        sha256,
        installer: installed,
    };
    Ok((file, receipt))
}

#[tauri::command]
pub(crate) async fn pick_local_update(
    selection: State<'_, Selection>,
    updates: State<'_, Updates>,
) -> Result<Option<Receipt>> {
    let _request = updates.request.try_lock().map_err(|_| BUSY)?;
    *selection.0.lock().map_err(|_| BUSY)? = None;
    let title = if target()? == "windows-x86_64" {
        "Pult_*_x64-setup.exe"
    } else {
        "pult-desktop.exe / Pult.exe"
    };
    let Some(file) = AsyncFileDialog::new()
        .set_title(title)
        .add_filter("Pult", &["exe"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let (path, receipt) = tauri::async_runtime::spawn_blocking(move || {
        let path = file.path().canonicalize().map_err(|_| INVALID)?;
        let (_, receipt) = inspect(&path)?;
        Ok::<_, Failure>((path, receipt))
    })
    .await
    .map_err(|_| INVALID)??;
    *selection.0.lock().map_err(|_| BUSY)? = Some((path, receipt.clone()));
    Ok(Some(receipt))
}

#[tauri::command]
pub(crate) async fn install_local_update(
    app: AppHandle,
    store: State<'_, Store>,
    selection: State<'_, Selection>,
    updates: State<'_, Updates>,
    sha256: String,
) -> Result<()> {
    if cfg!(debug_assertions) {
        return Err(Failure("Для установки нужна релизная сборка Pult."));
    }
    let _request = updates.request.try_lock().map_err(|_| BUSY)?;
    let (path, expected) = selection
        .0
        .lock()
        .map_err(|_| BUSY)?
        .clone()
        .ok_or(CHANGED)?;
    if sha256 != expected.sha256 {
        return Err(CHANGED);
    }
    let warning = label(
        "Run this local build and restart Pult? Its publisher has not been verified. Only approve builds you trust.",
        "Запустить локальную сборку и перезапустить Pult? Издатель не проверен. Продолжайте только для доверенной сборки.",
        "运行本地版本并重启 Pult？发布者未经验证。请仅批准可信版本。",
    );
    let answer = AsyncMessageDialog::new()
        .set_title(format!("Pult {} → {}", current_version(), expected.version))
        .set_description(format!(
            "{warning}\n\n{}\nSHA-256: {sha256}",
            path.display()
        ))
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::YesNo)
        .show()
        .await;
    if answer != MessageDialogResult::Yes {
        return Ok(());
    }

    let db = store.inner().clone();
    updates.installing.store(true, Ordering::Release);
    let result = tauri::async_runtime::spawn_blocking(move || {
        // Keep the approved file locked against changes through the handoff.
        let (_file, actual) = inspect(&path)?;
        if actual != expected {
            return Err(CHANGED);
        }
        let _idle = db.backup_for_update()?;
        if let Some(dir) = db.file.parent() {
            crate::window_state::flush(&app, dir);
        }
        let _watch = super::watch::arm(&db, &actual.version)?;
        if actual.installer {
            // Tauri NSIS handles replacement and relaunch in a separate process.
            std::process::Command::new(&path)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()
                .map_err(|_| INSTALL)?;
            std::process::exit(0);
        }
        self_replace::self_replace(&path).map_err(|_| INSTALL)?;
        app.restart()
    })
    .await
    .unwrap_or(Err(INSTALL));
    updates.installing.store(false, Ordering::Release);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Checks the locally built Windows artifacts without installing them"]
    fn packaged_windows_metadata() {
        let expected = env!("CARGO_PKG_VERSION");
        for name in [
            "pult-desktop.exe".to_string(),
            format!("bundle/nsis/Pult_{expected}_x64-setup.exe"),
        ] {
            let path = Path::new("target/release").join(&name);
            let build = version(&path).unwrap();
            assert_eq!(build.to_string(), expected);
            let bytes = std::fs::read(&path).unwrap();
            let installer = name.ends_with("-setup.exe");
            let filename = path.file_name().unwrap().to_str().unwrap();
            assert!(matches_package(filename, &build, installer, &bytes));
            assert!(!matches_package(filename, &build, !installer, &bytes));
        }
    }

    #[test]
    fn rejects_downgrades_wrong_names_and_cross_installation() {
        let future = Version::new(1, 0, 0);
        let nsis = b"MZ-NullsoftInst";
        let exe = b"MZ-__TAURI_BUNDLE_TYPE_VAR_UNK-app.pult.desktop";
        let name = "Pult_1.0.0_x64-setup.exe";
        assert!(validate(name, &future, true, nsis).is_ok());
        assert!(validate(name, &future, false, nsis).is_err());
        assert!(validate("Pult.exe", &future, false, exe).is_ok());
        assert!(validate("Pult.exe", &current_version(), false, exe).is_err());
        assert!(validate(name, &future, true, exe).is_err());
        assert!(validate("Other.exe", &future, false, exe).is_err());
    }
}
