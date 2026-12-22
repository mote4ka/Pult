//! Explicit desktop actions for the linked working folder. This module is
//! not registered as an agent tool and never accepts a shell command.
use crate::{
    domain::{Failure, Result},
    files::{allowed, FileArea},
    language::label,
    project_tools::git_read,
    providers::digest,
    repository::identity,
    storage::Store,
};
use git2::{Repository, StatusOptions};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use serde::Serialize;
use std::{path::Path, process::Stdio, time::Duration};
use tauri::State;
use tokio::process::Command;

const UNLINKED: Failure = Failure("Подключите рабочую папку проекта.");
const INVALID: Failure = Failure("Откройте рабочую папку Git с активной веткой и первым коммитом.");
const STALE: Failure = Failure("Состояние Git изменилось. Обновите список и проверьте файлы.");
const FAILED: Failure =
    Failure("Git не завершил операцию. Проверьте индекс, настройки Git и доступ к origin.");

fn visible(path: &str) -> bool {
    path.len() <= 1024
        && path.split('/').all(|part| {
            let p = part.to_ascii_lowercase();
            allowed(part)
                && !matches!(
                    p.as_str(),
                    "auth.json"
                        | "credentials"
                        | "credentials.json"
                        | "id_rsa"
                        | "id_ed25519"
                        | "secrets.json"
                )
                && ![".key", ".pfx", ".pem", ".p12", ".kdbx"]
                    .iter()
                    .any(|e| p.ends_with(e))
        })
}

fn folder(db: &Store, project: &str) -> Result<FileArea> {
    db.file_area(project)?.ok_or(UNLINKED)
}

#[tauri::command]
pub(crate) async fn browse_project(
    state: State<'_, Store>,
    project: String,
    path: String,
    listing: bool,
) -> Result<String> {
    crate::worker(state, move |db| {
        if !(visible(&path) || (listing && path == ".")) {
            return Err(UNLINKED);
        }
        let mut area = folder(&db, &project)?;
        let data = area.run(
            if listing {
                "project_list"
            } else {
                "project_read"
            },
            &path,
            &serde_json::Value::Null,
        )?;
        if !listing {
            return Ok(data);
        }
        let mut entries: Vec<String> = serde_json::from_str(&data).map_err(|_| UNLINKED)?;
        entries.retain(|entry| visible(entry.trim_end_matches('/')));
        Ok(serde_json::json!(entries).to_string())
    })
    .await
}

#[derive(Serialize)]
pub(crate) struct Overview {
    branch: String,
    head: String,
    files: Vec<String>,
    history: String,
    stamp: String,
    origin: bool,
}

fn overview(root: &Path) -> Result<Overview> {
    let repo = Repository::open(root).map_err(|_| INVALID)?;
    if identity(root)? != identity(repo.workdir().ok_or(INVALID)?)?
        || repo.state() != git2::RepositoryState::Clean
    {
        return Err(INVALID);
    }
    let reference = repo.head().map_err(|_| INVALID)?;
    if !reference.is_branch() {
        return Err(INVALID);
    }
    let branch = reference.shorthand().ok_or(INVALID)?.to_string();
    let head = reference.target().ok_or(INVALID)?.to_string();
    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false)
        .update_index(false);
    let status = repo.statuses(Some(&mut opts)).map_err(|_| INVALID)?;
    let mut files = vec![];
    let remote = repo.find_remote("origin").ok();
    let mut fingerprint = format!(
        "{:?}:{branch}:{head}:{:?}:{:?}",
        identity(root)?,
        remote.as_ref().and_then(|r| r.url()),
        remote.as_ref().and_then(|r| r.pushurl())
    );
    for item in status.iter() {
        let Some(path) = item.path().filter(|s| visible(s)) else {
            continue;
        };
        if item.status().is_conflicted() {
            return Err(INVALID);
        }
        let info = match root.join(path).symlink_metadata() {
            Ok(m) if m.is_file() => Some((m.len(), m.modified().map_err(|_| STALE)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            _ => continue,
        };
        let index = item.head_to_index().map(|d| d.new_file().id());
        fingerprint.push_str(&format!("{path:?}:{info:?}:{index:?}:{:?}", item.status()));
        files.push(path.to_owned());
        if files.len() > 3000 {
            return Err(INVALID);
        }
    }
    Ok(Overview {
        branch,
        head,
        files,
        history: git_read(root, "log")?,
        stamp: digest(&fingerprint),
        origin: remote.is_some(),
    })
}

#[tauri::command]
pub(crate) async fn git_overview(state: State<'_, Store>, project: String) -> Result<Overview> {
    crate::worker(state, move |db| overview(&folder(&db, &project)?.root)).await
}

#[tauri::command]
pub(crate) async fn git_patch(
    state: State<'_, Store>,
    project: String,
    path: String,
    stamp: String,
) -> Result<String> {
    crate::worker(state, move |db| {
        let mut area = folder(&db, &project)?;
        let current = overview(&area.root)?;
        if current.stamp != stamp || !current.files.contains(&path) {
            return Err(STALE);
        }
        let repo = Repository::open(&area.root).map_err(|_| INVALID)?;
        let tree = repo
            .head()
            .and_then(|r| r.peel_to_tree())
            .map_err(|_| INVALID)?;
        let before = match tree.get_path(Path::new(&path)) {
            Ok(entry) => {
                let blob = repo.find_blob(entry.id()).map_err(|_| INVALID)?;
                if blob.size() > 512 * 1024 || blob.is_binary() {
                    return Err(INVALID);
                }
                String::from_utf8(blob.content().to_vec()).map_err(|_| INVALID)?
            }
            Err(e) if e.code() == git2::ErrorCode::NotFound => String::new(),
            Err(_) => return Err(INVALID),
        };
        let after = if area.root.join(&path).try_exists().map_err(|_| STALE)? {
            area.run("project_read", &path, &serde_json::Value::Null)?
        } else {
            String::new()
        };
        let mut patch = git2::Patch::from_buffers(
            before.as_bytes(),
            Some(Path::new(&path)),
            after.as_bytes(),
            Some(Path::new(&path)),
            None,
        )
        .map_err(|_| INVALID)?;
        let buf = patch.to_buf().map_err(|_| INVALID)?;
        let text = std::str::from_utf8(&buf).map_err(|_| INVALID)?;
        Ok(text.to_owned())
    })
    .await
}

fn valid_selection(view: &Overview, push: bool, files: &[String], message: &str) -> bool {
    if push {
        return view.origin && files.is_empty() && message.is_empty();
    }
    !message.trim().is_empty()
        && message.len() <= 2048
        && !message.contains('\0')
        && !files.is_empty()
        && files.len() <= 200
        && files.iter().all(|p| view.files.contains(p))
}

async fn git(root: &Path, args: &[&str], paths: &[String]) -> Result<()> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let result = tokio::time::timeout(
        Duration::from_secs(120),
        command
            .current_dir(root)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .arg("--literal-pathspecs")
            .args(args)
            .args(paths)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    if result.success() {
        Ok(())
    } else {
        Err(FAILED)
    }
}

#[tauri::command]
pub(crate) async fn git_apply(
    state: State<'_, Store>,
    project: String,
    stamp: String,
    files: Vec<String>,
    message: String,
    push: bool,
) -> Result<bool> {
    let root = folder(&state, &project)?.root;
    let current = overview(&root)?;
    if current.stamp != stamp || !valid_selection(&current, push, &files, &message) {
        return Err(STALE);
    }
    let action = if push {
        format!(
            "git push origin {}:refs/heads/{}",
            current.head, current.branch
        )
    } else {
        format!(
            "git commit · {}\n{}\n\n{}",
            current.branch,
            message,
            files.join("\n")
        )
    };
    let warning=label("Run Git in this trusted folder? Git hooks may run. A commit includes the full working copies of selected files.",
        "Запустить Git в этой доверенной папке? Могут выполниться хуки Git. В коммит войдут полные рабочие версии выбранных файлов.",
        "在此可信目录运行 Git？可能执行 Git 钩子。提交包含所选文件的完整工作副本。");
    if AsyncMessageDialog::new()
        .set_title("Pult · Git")
        .set_description(format!("{warning}\n{}\n\n{action}", root.display()))
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::YesNo)
        .show()
        .await
        != MessageDialogResult::Yes
    {
        return Ok(false);
    }
    let _idle = state.activity(true)?;
    if folder(&state, &project)?.root != root || overview(&root)?.stamp != stamp {
        return Err(STALE);
    }
    if push {
        git(
            &root,
            &[
                "push",
                "origin",
                &format!("{}:refs/heads/{}", current.head, current.branch),
            ],
            &[],
        )
        .await?;
    } else {
        git(&root, &["add", "-A", "--"], &files).await?;
        git(&root, &["commit", "--only", "-m", &message, "--"], &files).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn literal_paths_commit_only_the_selection_and_push_to_a_local_fixture() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("sample");
        let repo = Repository::init(&root).unwrap();
        let bare = Repository::init_bare(temp.path().join("remote")).unwrap();
        repo.remote("origin", bare.path().to_str().unwrap())
            .unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Pult Test").unwrap();
        config
            .set_str("user.email", "pult@example.invalid")
            .unwrap();
        config.set_bool("commit.gpgsign", false).unwrap();
        let who = git2::Signature::now("Pult Test", "pult@example.invalid").unwrap();
        let tree = repo
            .find_tree(repo.index().unwrap().write_tree().unwrap())
            .unwrap();
        repo.commit(Some("HEAD"), &who, &who, "base", &tree, &[])
            .unwrap();
        std::fs::write(root.join("staged.txt"), "unrelated").unwrap();
        std::fs::write(root.join("part[1].txt"), "chosen").unwrap();
        let chosen = vec!["part[1].txt".to_owned()];
        git(&root, &["add", "--"], &["staged.txt".into()])
            .await
            .unwrap();
        let before = overview(&root).unwrap();
        assert!(valid_selection(&before, false, &chosen, "test"));
        git(&root, &["add", "-A", "--"], &chosen).await.unwrap();
        git(&root, &["commit", "--only", "-m", "test", "--"], &chosen)
            .await
            .unwrap();
        let after = overview(&root).unwrap();
        assert_ne!(before.stamp, after.stamp);
        assert_eq!(after.files, ["staged.txt"]);
        assert!(after.history.contains("test"));
        let branch = format!("refs/heads/{}", after.branch);
        git(
            &root,
            &["push", "origin", &format!("{}:{branch}", after.head)],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(bare.refname_to_id(&branch).unwrap().to_string(), after.head);
        assert_eq!(
            bare.find_commit(bare.refname_to_id(&branch).unwrap())
                .unwrap()
                .tree()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn only_listed_files_and_explicit_push_are_possible() {
        for p in [
            ".env",
            "dir/../file",
            "dir/.git/config",
            "key.pem",
            "auth.json",
            "A:\\bad",
            "/etc/file",
        ] {
            assert!(!visible(p));
        }
        let view = Overview {
            files: vec!["a b".into()],
            branch: "main".into(),
            head: String::new(),
            origin: true,
            stamp: String::new(),
            history: String::new(),
        };
        assert!(valid_selection(&view, false, &["a b".into()], "reviewed"));
        assert!(!valid_selection(
            &view,
            false,
            &["other".into()],
            "reviewed"
        ));
        assert!(!valid_selection(&view, false, &[], "reviewed"));
        assert!(!valid_selection(&view, true, &["a b".into()], ""));
        assert!(valid_selection(&view, true, &[], ""));
    }
}
