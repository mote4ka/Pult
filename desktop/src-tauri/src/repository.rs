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

pub(crate) fn identity(root: &Path) -> Result<String> {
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
    fn link_selected_folder(
        &self,
        project: String,
        revision: i64,
        root: &Path,
    ) -> Result<Snapshot> {
        let folder_id = identity(root)?;
        inspect(root, &folder_id)?;
        let folder = root.to_str().ok_or(INVALID)?.to_owned();
        self.apply(
            revision,
            Change::LinkRepository {
                project,
                folder,
                folder_id,
            },
        )
    }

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
        .set_title(crate::language::label(
            "Allow Pult to check the Git folder locally",
            "Разрешить Pult локальную проверку папки Git",
            "允许 Pult 在本地检查 Git 文件夹",
        ))
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let root = choice.path().to_path_buf();
    super::worker(state, move |db| {
        db.link_selected_folder(project, revision, &root).map(Some)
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
    fn selected_folder_change_requires_review_even_for_an_identical_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("pult.db"),
            source: dir.path().join("unused"),
        };
        let root = dir.path().join("Папка с пробелами");
        let copy = dir.path().join("other");
        let repo = Repository::init(&root).unwrap();
        let select =
            |revision, path: &Path| db.link_selected_folder("first".into(), revision, path);
        assert!(select(0, &root).is_err());
        let sig = git2::Signature::now("test", "test@example.org").unwrap();
        let tree = repo
            .find_tree(repo.index().unwrap().write_tree().unwrap())
            .unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
            .unwrap();
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        assert!(select(0, &nested).is_err());
        select(0, &root).unwrap();
        let original = db.repository("first").unwrap();
        let review = crate::context::Review {
            project: "first".into(),
            chat: "first".into(),
            profile: "codex".into(),
            identity: "A".into(),
            version: "1".into(),
            fresh: false,
            context: "approved".into(),
            memory: None,
            shared: vec![],
            revision: 1,
            stamp: Some(original.stamp.clone()),
        };
        let grants = crate::context::Approvals::default();
        let token = grants.issue(&db, review).unwrap();
        Repository::clone(root.to_str().unwrap(), &copy).unwrap();
        select(1, &copy).unwrap();
        let next = db.repository("first").unwrap();
        assert_eq!(original.head, next.head);
        assert_ne!(original.stamp, next.stamp);
        assert!(db.verify_repository("first", &original.stamp).is_err());
        assert!(grants
            .take("first", &token)
            .unwrap()
            .check(&db.open().unwrap())
            .is_err());
        assert!(select(2, &nested).is_err());
        assert_eq!(db.repository("first").unwrap().stamp, next.stamp);
    }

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
