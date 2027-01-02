//! Interactive selection only. The caller cannot supply a command, path or region.
use crate::domain::{Failure, Result};

const FAILED: Failure = Failure("Could not capture the selected area.");

#[cfg(any(target_os = "macos", test))]
fn selected_png(select: impl FnOnce(&std::path::Path) -> Result<bool>) -> Result<Vec<u8>> {
    use std::io::Read;
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let dir = builder
        .prefix("pult-screen-")
        .tempdir()
        .map_err(|_| FAILED)?;
    let path = dir.path().join("selection.png");
    if !select(&path)? {
        return Ok(vec![]);
    }
    const LIMIT: u64 = 16 * 1024 * 1024;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| FAILED)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| FAILED)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Failure("Choose files up to 16 MiB each."));
    }
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(FAILED);
    }
    Ok(bytes)
}

#[cfg(target_os = "macos")]
fn capture() -> Result<Vec<u8>> {
    // Only one system selection overlay at a time, including split chats.
    static SELECTING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = SELECTING.try_lock().map_err(|_| FAILED)?;
    selected_png(|path| {
        let result = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-i", "-s", "-x", "-t", "png"])
            .arg(path)
            .output()
            .map_err(|_| FAILED)?;
        if result.status.success() && path.is_file() {
            Ok(true)
        } else if !path.exists() && result.stderr.is_empty() {
            // Escape can exit with status 1, without creating a file.
            Ok(false)
        } else {
            Err(FAILED)
        }
    })
}

#[tauri::command]
pub(crate) async fn capture_screenshot() -> Result<tauri::ipc::Response> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(capture)
            .await
            .map_err(|_| FAILED)?
            .map(tauri::ipc::Response::new)
    }
    #[cfg(not(target_os = "macos"))]
    Err(FAILED)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn screenshot_returns_only_selected_png_and_cleans_up_after_every_exit() {
        let png = b"\x89PNG\r\n\x1a\nselected";
        let mut file = std::path::PathBuf::new();
        for result in ["selected", "cancel", "invalid", "denied", "oversize"] {
            let image = selected_png(|path| {
                file = path.to_owned();
                std::fs::write(path, png).unwrap();
                match result {
                    "cancel" => return Ok(false),
                    "invalid" => std::fs::write(path, "not an image").unwrap(),
                    "denied" => return Err(FAILED),
                    "oversize" => std::fs::OpenOptions::new()
                        .write(true)
                        .open(path)
                        .unwrap()
                        .set_len(16 * 1024 * 1024 + 1)
                        .unwrap(),
                    _ => {}
                }
                Ok(true)
            });
            assert!(!file.parent().unwrap().exists());
            match result {
                "selected" => assert_eq!(image.unwrap(), png),
                "cancel" => assert!(image.unwrap().is_empty()),
                _ => assert!(image.is_err()),
            }
        }
    }
}
