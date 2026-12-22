use super::{Failure, INVALID};
use std::io::ErrorKind;
use tauri_plugin_updater::Error;

const RELOCATE: Failure = Failure(
    "Pult запущен из папки только для чтения. Закройте Pult (⌘Q), перетащите Pult.app в «Программы» через Finder и откройте его оттуда.",
);
const MANUAL: Failure = Failure(
    "Не удалось заменить Pult.app. Закройте Pult и установите новую версию из архива Pult-macOS.zip вручную.",
);

#[cfg(target_os = "macos")]
pub(super) fn check_location() -> super::Result<()> {
    // Gatekeeper may run a downloaded app from a temporary, read-only mount.
    // Check the volume of the running executable, not the original Finder path.
    let exe = tauri::utils::platform::current_exe().map_err(|_| MANUAL)?;
    let volume = nix::sys::statvfs::statvfs(exe.as_path()).map_err(|_| MANUAL)?;
    check_mount(volume.flags())
}

#[cfg(target_os = "macos")]
fn check_mount(flags: nix::sys::statvfs::FsFlags) -> super::Result<()> {
    if flags.contains(nix::sys::statvfs::FsFlags::ST_RDONLY) {
        Err(RELOCATE)
    } else {
        Ok(())
    }
}

pub(super) fn install_error(error: Error) -> Failure {
    match error {
        Error::Io(e) => match e.kind() {
            ErrorKind::ReadOnlyFilesystem => RELOCATE,
            ErrorKind::PermissionDenied => Failure(
                "macOS не разрешила заменить Pult.app. Повторите установку и подтвердите запрос macOS или замените приложение через Finder.",
            ),
            ErrorKind::StorageFull => Failure(
                "Для обновления Pult не хватает места на диске. Освободите место и повторите установку.",
            ),
            _ => MANUAL,
        },
        Error::Minisign(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => INVALID,
        _ => MANUAL,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn blocks_read_only_volumes_and_allows_the_build_directory() {
        use nix::sys::statvfs::FsFlags;
        assert_eq!(
            check_mount(FsFlags::ST_RDONLY | FsFlags::ST_NOSUID)
                .unwrap_err()
                .0,
            RELOCATE.0
        );
        assert!(check_mount(FsFlags::ST_NOSUID).is_ok());
        check_location().unwrap();
    }

    #[test]
    fn distinguishes_a_read_only_mount_from_permissions_and_storage() {
        let message = |kind: ErrorKind| install_error(Error::Io(kind.into())).0;
        assert_eq!(message(ErrorKind::ReadOnlyFilesystem), RELOCATE.0);
        assert!(message(ErrorKind::PermissionDenied).contains("не разрешила"));
        assert!(message(ErrorKind::StorageFull).contains("не хватает места"));
        assert_eq!(message(ErrorKind::Other), MANUAL.0);
        assert_eq!(install_error(Error::MissingSignedVersion).0, INVALID.0);
    }
}
