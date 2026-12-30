//! User clicks in a project answer. No agent tool, shell command or argument list.
use crate::{
    files::allowed,
    language::label,
    permissions::{effective, Mode, Right},
    storage::{linked_roots, Store},
    Failure, Result,
};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use std::path::{Path, PathBuf};

const INVALID: Failure = Failure("Файл недоступен. Проверьте путь и подключённые папки проекта.");
const DENIED: Failure = Failure("Действие запрещено в настройках прав проекта.");
const FAILED: Failure = Failure("Не удалось открыть локальный файл.");
const CHANGED: Failure = Failure("Файл изменился. Проверьте его перед запуском.");

#[derive(Debug, PartialEq)]
enum Action {
    Folder,
    View,
    Launch(String),
}

#[derive(Debug, PartialEq)]
struct Target {
    path: PathBuf,
    action: Action,
}

fn normal_path(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > 4096
        || raw.contains(['\\', '"', '<', '>', '|', '?', '*'])
        || raw.contains("//")
        || !crate::project_tools::visible(raw)
    {
        return false;
    }
    let path = Path::new(raw);
    if path.has_root() != path.is_absolute() || raw.split('/').any(|p| matches!(p, "." | "..")) {
        return false;
    }
    path.components().all(|c| match c {
        #[cfg(windows)]
        std::path::Component::Prefix(p) => {
            matches!(p.kind(), std::path::Prefix::Disk(_)) && path.is_absolute()
        }
        std::path::Component::RootDir => true,
        std::path::Component::Normal(name) => !name.to_string_lossy().contains(':'),
        _ => false,
    })
}

fn local_root(root: &str) -> Result<PathBuf> {
    #[cfg(windows)]
    let root = root.strip_prefix(r"\\?\").unwrap_or(root);
    let path = PathBuf::from(root);
    if !path.is_absolute() || !normal_path(&root.replace('\\', "/")) {
        return Err(INVALID);
    }
    Ok(path)
}

// Compare complete components and always use the trusted spelling of the root.
fn within<'a>(source: &'a Path, root: &Path) -> Option<&'a Path> {
    let mut parts = source.components();
    for prefix in root.components() {
        let next = parts.next()?;
        #[cfg(windows)]
        let same = prefix.as_os_str().to_str()?.to_lowercase()
            == next.as_os_str().to_str()?.to_lowercase();
        #[cfg(not(windows))]
        let same = prefix == next;
        if !same {
            return None;
        }
    }
    Some(parts.as_path())
}

fn resolve(db: &Store, project: &str, raw: &str, reveal: bool) -> Result<Target> {
    if !normal_path(raw) {
        return Err(INVALID);
    }
    let conn = db.open()?;
    let rules = effective(&conn, project)?;
    if rules.get(&Right::Read) == Some(&Mode::Deny) {
        return Err(DENIED);
    }
    let source = Path::new(raw);
    // Relative links always belong to the primary folder, even if a different
    // folder also contains a file with the same name.
    for (index, link) in linked_roots(&conn, project)?.iter().enumerate() {
        let Ok(root) = local_root(&link.path) else {
            continue;
        };
        let relative = if source.is_absolute() {
            let Some(relative) = within(source, &root) else {
                continue;
            };
            relative
        } else if index == 0 {
            source
        } else {
            continue;
        };
        if crate::repository::identity(&root)? != link.fingerprint {
            return Err(INVALID);
        }
        let mut path = root.clone();
        for part in relative.components() {
            if !part.as_os_str().to_str().is_some_and(allowed) {
                return Err(INVALID);
            }
            path.push(part);
            let meta = path.symlink_metadata().map_err(|_| INVALID)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(INVALID);
                }
            }
            if !meta.is_file() && !meta.is_dir() {
                return Err(INVALID);
            }
        }
        if !path
            .canonicalize()
            .map_err(|_| INVALID)?
            .starts_with(root.canonicalize().map_err(|_| INVALID)?)
        {
            return Err(INVALID);
        }
        if path.is_dir() {
            return Ok(Target {
                path,
                action: Action::Folder,
            });
        }
        #[cfg(unix)]
        let reveal = {
            use std::os::unix::fs::PermissionsExt;
            reveal || path.metadata().map_err(|_| INVALID)?.permissions().mode() & 0o111 != 0
        };
        let extension = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let action = match extension.as_str() {
            _ if reveal => Action::Folder,
            "mp4" | "mov" | "avi" | "mkv" | "webm" | "m4v" | "wmv" | "mpg" | "mpeg" | "mp3"
            | "wav" | "flac" | "m4a" | "ogg" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "pdf"
            | "txt" => Action::View,
            "exe" | "cmd" | "bat" if cfg!(windows) => {
                if rules.get(&Right::Terminal) == Some(&Mode::Deny) {
                    return Err(DENIED);
                }
                if path.to_string_lossy().contains(['%', '!', '&', '^']) {
                    return Err(INVALID);
                }
                Action::Launch(crate::recovery::checksum(&path).map_err(|_| INVALID)?)
            }
            // Shortcuts, URL files and unknown associations may execute commands.
            _ => Action::Folder,
        };
        if action == Action::Folder {
            path.pop();
        }
        return Ok(Target { path, action });
    }
    Err(INVALID)
}

#[cfg(windows)]
fn open(target: Target) -> Result<()> {
    use std::{os::windows::ffi::OsStrExt, ptr::null};
    use windows_sys::Win32::{
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let file = wide(&target.path);
    let dir = wide(target.path.parent().ok_or(INVALID)?);
    let cwd = if matches!(target.action, Action::Launch(_)) {
        dir.as_ptr()
    } else {
        null()
    };
    // Shell extensions can require COM on the calling thread. Only balance a
    // successful initialization (including S_FALSE) on this same worker.
    let initialized = unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) } >= 0;
    // SAFETY: NUL-terminated buffers live through the call. lpFile is an
    // absolute local path. No link text is interpreted as command parameters.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            file.as_ptr(),
            null(),
            cwd,
            SW_SHOWNORMAL,
        )
    };
    if initialized {
        unsafe { CoUninitialize() };
    }
    if result as isize > 32 {
        Ok(())
    } else {
        Err(FAILED)
    }
}

#[cfg(not(windows))]
fn open(target: Target) -> Result<()> {
    // Opening a directory ending in .app on macOS would launch the bundle.
    #[cfg(target_os = "macos")]
    if target.action == Action::Folder {
        return std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(target.path)
            .status()
            .ok()
            .filter(|s| s.success())
            .map(|_| ())
            .ok_or(FAILED);
    }
    open::that(target.path).map_err(|_| FAILED)
}

#[tauri::command]
pub(crate) async fn open_local_link(
    state: tauri::State<'_, Store>,
    project: String,
    path: String,
    reveal: bool,
) -> Result<()> {
    let (target, project, path) = crate::worker(state.clone(), move |db| {
        Ok((resolve(&db, &project, &path, reveal)?, project, path))
    })
    .await?;
    if matches!(target.action, Action::Launch(_)) {
        let warning = label(
            "Run this file? It can change files and run commands with your permissions. Only run it if you trust its contents.",
            "Запустить файл? Он сможет изменять файлы и выполнять команды с вашими правами. Продолжайте, только если доверяете содержимому.",
            "运行此文件？它可以使用您的权限更改文件和执行命令。仅在信任其内容时继续。");
        if AsyncMessageDialog::new()
            .set_title("Pult")
            .set_description(format!("{warning}\n\n{}", target.path.display()))
            .set_level(MessageLevel::Warning)
            .set_buttons(MessageButtons::YesNo)
            .show()
            .await
            != MessageDialogResult::Yes
        {
            return Ok(());
        }
    }
    crate::worker(state, move |db| {
        if matches!(target.action, Action::Launch(_))
            && target != resolve(&db, &project, &path, reveal)?
        {
            return Err(CHANGED);
        }
        open(target)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::tests::fixture;
    use std::fs;

    #[test]
    fn project_video_and_reveal_resolve_without_opening_a_player() {
        let (_dir, db, root, id) = fixture();
        let name = "До и после.mp4";
        let video = root.join(name);
        fs::write(&video, []).unwrap();
        for path in [name.to_owned(), video.to_string_lossy().replace('\\', "/")] {
            let view = resolve(&db, &id, &path, false).unwrap();
            assert_eq!(view.action, Action::View);
            assert_eq!(view.path, video);
            assert_eq!(
                resolve(&db, &id, &path, true).unwrap(),
                Target {
                    action: Action::Folder,
                    path: root.clone()
                }
            );
        }
        let mut rules = effective(&db.open().unwrap(), &id).unwrap();
        rules.insert(Right::Read, Mode::Deny);
        db.change_rules(1, Some(&id), Some(&rules)).unwrap();
        assert_eq!(resolve(&db, &id, name, false).unwrap_err().0, DENIED.0);
    }

    #[test]
    fn rejects_nonlocal_hidden_missing_and_unlinked_paths() {
        let (dir, db, root, id) = fixture();
        fs::write(root.join(".private.mp4"), []).unwrap();
        let outside = dir.path().join("project-other");
        fs::create_dir(&outside).unwrap();
        let outside = outside.join("outside.mov");
        fs::write(&outside, []).unwrap();
        for name in [
            ".private.mp4",
            "missing.mkv",
            "../project-other/outside.mov",
            "/../file",
            "C:foo",
            "a.mp4:other",
            "file:///C:/test.mp4",
            "//host/share/x",
            r"\\?\C:\x",
            "video\u{202e}.exe",
            "dir/../x",
            "NUL.mp4",
            "abc.mp4\0.exe",
            &outside.to_string_lossy().replace('\\', "/"),
        ] {
            assert!(resolve(&db, &id, name, false).is_err(), "{name}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside, root.join("alias.mp4")).unwrap();
            assert!(resolve(&db, &id, "alias.mp4", false).is_err());
        }
    }

    #[test]
    fn only_a_linked_absolute_path_can_select_a_secondary_root() {
        let (dir, db, root, id) = fixture();
        let other = dir.path().join(".workspace").join("Проект");
        fs::create_dir_all(&other).unwrap();
        let video = other.join("clip.webm");
        fs::write(&video, []).unwrap();
        db.open()
            .unwrap()
            .execute(
                "INSERT INTO project_extra_roots(project,slot,root,fingerprint) VALUES(?1,2,?2,?3)",
                rusqlite::params![
                    id,
                    other.to_str().unwrap(),
                    crate::repository::identity(&other).unwrap()
                ],
            )
            .unwrap();
        assert!(resolve(&db, &id, "clip.webm", false).is_err());
        let raw = video.to_string_lossy().replace('\\', "/");
        #[cfg(windows)]
        let raw = raw.replace("Проект", "проект");
        assert_eq!(resolve(&db, &id, &raw, false).unwrap().path, video);
        fs::write(root.join("clip.webm"), []).unwrap();
        assert_eq!(
            resolve(&db, &id, "clip.webm", false).unwrap().path,
            root.join("clip.webm")
        );
        db.open()
            .unwrap()
            .execute(
                "UPDATE project_extra_roots SET fingerprint='stale' WHERE project=?1",
                [&id],
            )
            .unwrap();
        assert!(resolve(&db, &id, &raw, false).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn executable_disguised_as_movie_only_reveals_folder() {
        use std::os::unix::fs::PermissionsExt;
        let (_dir, db, root, id) = fixture();
        let file = root.join("movie.mp4");
        fs::write(&file, []).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve(&db, &id, "movie.mp4", false).unwrap().action,
            Action::Folder
        );
    }

    #[test]
    fn shortcuts_and_unrecognized_files_only_open_the_folder() {
        let (_dir, db, root, id) = fixture();
        for name in [
            "redirect.url",
            "movie.mp4.lnk",
            "data.reg",
            "loader.ps1",
            "project.rs",
        ] {
            fs::write(root.join(name), []).unwrap();
            let target = resolve(&db, &id, name, false).unwrap();
            assert_eq!(target.action, Action::Folder);
            assert_eq!(target.path, root);
        }
    }

    #[cfg(windows)]
    #[test]
    fn launcher_needs_confirmation_and_is_bound_to_contents_and_permissions() {
        let (_dir, db, root, id) = fixture();
        for name in ["Start Animation Studio.cmd", "Launch.bat", "Run.EXE"] {
            let path = root.join(name);
            fs::write(&path, "first").unwrap();
            let first = resolve(&db, &id, name, false).unwrap();
            assert!(matches!(first.action, Action::Launch(_)));
            fs::write(&path, "changed").unwrap();
            assert_ne!(first, resolve(&db, &id, name, false).unwrap());
            assert_eq!(
                resolve(&db, &id, name, true).unwrap().action,
                Action::Folder
            );
        }
        fs::write(root.join("a&b.cmd"), []).unwrap();
        assert!(resolve(&db, &id, "a&b.cmd", false).is_err());
        let mut rules = effective(&db.open().unwrap(), &id).unwrap();
        rules.insert(Right::Terminal, Mode::Deny);
        db.change_rules(1, Some(&id), Some(&rules)).unwrap();
        assert_eq!(
            resolve(&db, &id, "Launch.bat", false).unwrap_err().0,
            DENIED.0
        );
    }
}
