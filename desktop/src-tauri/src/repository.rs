use crate::{
    domain::{Change, Failure, Result, Snapshot},
    providers::digest,
    storage::Store,
};
use git2::{Repository, StatusOptions};
use serde::Serialize;
use std::path::Path;
use tauri::State;

const INVALID: Failure =
    Failure("Выберите корневую папку локального проекта Git с первым коммитом.");
const MOVED: Failure = Failure("Папка проекта изменилась или недоступна. Подключите её заново.");
const CHANGED: Failure =
    Failure("Ветка, коммит или правки изменились. Снова откройте «Контекст» и проверьте текст.");

#[derive(Serialize, Debug)]
pub struct Revision {
    branch: String,
    head: String,
    changes: usize,
    stamp: String,
}

fn identity(root: &Path) -> Result<String> {
    let path = root.canonicalize().map_err(|_| MOVED)?;
    let meta = path.metadata().map_err(|_| MOVED)?;
    #[cfg(unix)]
    let key = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino())
    };
    #[cfg(windows)]
    let key = {
        use std::os::windows::fs::MetadataExt;
        meta.creation_time()
    };
    Ok(digest(&format!("{path:?}:{key:?}")))
}

// libgit2 reads the selected worktree locally. No commands, hooks or remote URLs.
fn inspect(root: &Path, expected: &str) -> Result<Revision> {
    if identity(root)? != expected {
        return Err(MOVED);
    }
    let repo = Repository::open(root).map_err(|_| INVALID)?;
    if identity(repo.workdir().ok_or(INVALID)?)? != expected {
        return Err(INVALID);
    }
    let reference = repo.head().map_err(|_| INVALID)?;
    let head = reference.target().ok_or(INVALID)?.to_string();
    let branch = if reference.is_branch() {
        reference.shorthand().ok_or(INVALID)?.to_owned()
    } else {
        "HEAD".into()
    };
    let mut options = StatusOptions::new();
    options
        .include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false)
        .update_index(false);
    let status = repo.statuses(Some(&mut options)).map_err(|_| MOVED)?;
    let mut data = format!("{expected}:{branch}:{head}");
    // Only the fingerprint leaves this function. Include staging IDs and metadata
    // so edits to a file that is already dirty also invalidate the preview.
    for entry in status.iter() {
        let path = entry.path().ok_or(INVALID)?;
        let local = Path::new(path);
        if !local
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
        {
            return Err(INVALID);
        }
        let staged = entry.head_to_index().map(|d| d.new_file().id());
        let meta = match root.join(local).symlink_metadata() {
            Ok(m) => Some((m.len(), m.modified().map_err(|_| MOVED)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err(MOVED),
        };
        data.push_str(&format!(
            "{path:?}:{:?}:{staged:?}:{meta:?}",
            entry.status()
        ));
    }
    Ok(Revision {
        branch,
        head,
        changes: status.len(),
        stamp: digest(&data),
    })
}

impl Store {
    fn repository(&self, project: &str) -> Result<Revision> {
        let (folder, id): (String, String) = self
            .open()?
            .query_row(
                "SELECT folder,folder_id FROM projects WHERE id=?1 AND folder IS NOT NULL",
                [project],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| MOVED)?;
        inspect(Path::new(&folder), &id)
    }

    pub(crate) fn verify_repository(&self, project: &str, stamp: &str) -> Result<()> {
        if self.repository(project)?.stamp != stamp {
            return Err(CHANGED);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn link_repository(
    state: State<'_, Store>,
    project: String,
    revision: i64,
) -> Result<Option<Snapshot>> {
    let Some(choice) = rfd::AsyncFileDialog::new()
        .set_title("Разрешить Пульту локальную проверку папки Git")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let root = choice.path().to_path_buf();
    super::worker(state, move |db| {
        let folder_id = identity(&root)?;
        inspect(&root, &folder_id)?;
        let folder = root.to_str().ok_or(INVALID)?.to_owned();
        db.apply(
            revision,
            Change::LinkRepository {
                project,
                folder,
                folder_id,
            },
        )
        .map(Some)
    })
    .await
}

#[tauri::command]
pub async fn repository_status(state: State<'_, Store>, project: String) -> Result<Revision> {
    super::worker(state, move |db| db.repository(&project)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn dirty_edits_branch_changes_and_folder_replacement_expire_the_stamp() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let repo = Repository::init(root).unwrap();
        let mut index = repo.index().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("test", "test@example.org").unwrap();
        let oid = repo
            .commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
            .unwrap();
        let id = identity(root).unwrap();
        let clean = inspect(root, &id).unwrap();
        assert_eq!(clean.changes, 0);
        let dbdir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dbdir.path().join("pult.db"),
            source: dbdir.path().join("unused"),
        };
        db.apply(
            0,
            Change::LinkRepository {
                project: "first".into(),
                folder: root.to_str().unwrap().into(),
                folder_id: id.clone(),
            },
        )
        .unwrap();
        db.verify_repository("first", &clean.stamp).unwrap();
        let file = root.join("private.txt");
        fs::write(&file, "A").unwrap();
        let first = inspect(root, &id).unwrap();
        assert_eq!(first.changes, 1);
        assert_ne!(clean.stamp, first.stamp);
        assert!(db.verify_repository("first", &clean.stamp).is_err());
        db.verify_repository("first", &first.stamp).unwrap();
        db.apply(
            1,
            Change::UnlinkRepository {
                project: "first".into(),
            },
        )
        .unwrap();
        assert!(db.repository("first").is_err());
        assert!(!serde_json::to_string(&first).unwrap().contains("private"));
        fs::write(file, "another change").unwrap();
        let second = inspect(root, &id).unwrap();
        assert_ne!(first.stamp, second.stamp);
        repo.branch("new-name", &repo.find_commit(oid).unwrap(), false)
            .unwrap();
        repo.set_head("refs/heads/new-name").unwrap();
        assert_ne!(second.stamp, inspect(root, &id).unwrap().stamp);
        assert!(inspect(root, "another folder").is_err());
    }
}
