//! Project files are an explicit capability, independent of the Git context preview.
use crate::{
    domain::{Change, Failure, FolderLink, Result, Snapshot},
    permissions::{Grant, Prompts},
    providers::digest,
    repository::identity,
    storage::Store,
};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;

const MOVED: Failure = Failure("Нет доступа к рабочей папке. Подключите её заново.");
const ACCESS: Failure = Failure("Откройте отдельную папку проекта с доступом на чтение и запись.");
const FILE: Failure =
    Failure("Путь или файл недоступен. Используйте обычный текстовый файл в папке проекта.");
const CHANGED: Failure =
    Failure("Файл изменился или ещё не прочитан. Прочитайте его перед заменой.");
const LIMIT: u64 = 512 * 1024;

#[derive(Default)]
pub(crate) struct PendingFolder(std::sync::Mutex<Option<PickedFolder>>);

#[derive(Clone, serde::Serialize)]
pub(crate) struct PickedFolder {
    token: String,
    paths: Vec<String>,
    #[serde(skip)]
    roots: Vec<FolderLink>,
}

impl PendingFolder {
    fn stage(&self, db: &Store, paths: &[PathBuf]) -> Result<PickedFolder> {
        let roots = db.validate_roots(paths)?;
        let picked = PickedFolder {
            token: uuid::Uuid::new_v4().to_string(),
            paths: roots.iter().map(|root| root.path.clone()).collect(),
            roots,
        };
        *self.0.lock().map_err(|_| ACCESS)? = Some(picked.clone());
        Ok(picked)
    }

    pub(crate) fn create(
        &self,
        db: &Store,
        revision: i64,
        name: String,
        token: String,
    ) -> Result<Snapshot> {
        let mut pending = self.0.lock().map_err(|_| ACCESS)?;
        let picked = pending.as_ref().filter(|p| p.token == token).ok_or(MOVED)?;
        for link in &picked.roots {
            if db.validate_root(Path::new(&link.path))? != link.fingerprint {
                return Err(MOVED);
            }
        }
        let next = db.apply(
            revision,
            Change::CreateLinkedProject {
                name,
                roots: picked.roots.clone(),
            },
        )?;
        *pending = None;
        Ok(next)
    }
}

#[tauri::command]
pub(crate) async fn pick_project_folder(
    state: State<'_, Store>,
    pending: State<'_, std::sync::Arc<PendingFolder>>,
) -> Result<Option<PickedFolder>> {
    let Some(paths) = choose_roots(false).await else {
        return Ok(None);
    };
    let picked = pending.inner().clone();
    crate::worker(state, move |db| picked.stage(&db, &paths).map(Some)).await
}

async fn choose_roots(append: bool) -> Option<Vec<PathBuf>> {
    let title = if append {
        crate::language::label(
            "Add folders with this project's agent permissions",
            "Добавить папки с текущими правами агента проекта",
            "使用此项目的代理权限添加文件夹",
        )
    } else {
        crate::language::label(
            "Choose one or more folders with default agent permissions",
            "Выберите одну или несколько папок с общими правами агента",
            "使用默认代理权限选择一个或多个文件夹",
        )
    };
    rfd::AsyncFileDialog::new()
        .set_title(title)
        .pick_folders()
        .await
        .map(|items| items.iter().map(|item| item.path().to_owned()).collect())
}

#[tauri::command]
pub async fn link_files(
    state: State<'_, Store>,
    project: String,
    revision: i64,
    append: Option<bool>,
) -> Result<Option<Snapshot>> {
    let append = append.unwrap_or(false);
    let Some(paths) = choose_roots(append).await else {
        return Ok(None);
    };
    crate::worker(state, move |db| {
        db.link_files(project, revision, &paths, append).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn detach_folder(
    state: State<'_, Store>,
    project: String,
    revision: i64,
    slot: usize,
) -> Result<Snapshot> {
    crate::worker(state, move |db| db.detach_folder(project, revision, slot)).await
}

impl Store {
    fn validate_root(&self, root: &Path) -> Result<String> {
        let path = root.canonicalize().map_err(|_| ACCESS)?;
        let home = std::env::home_dir()
            .ok_or(ACCESS)?
            .canonicalize()
            .map_err(|_| ACCESS)?;
        let data = self
            .file
            .parent()
            .ok_or(ACCESS)?
            .canonicalize()
            .map_err(|_| ACCESS)?;
        if path.parent().is_none()
            || !path.is_dir()
            || home.starts_with(&path)
            || path.starts_with(home.join(".codex"))
            || data.starts_with(&path)
            || path.starts_with(data)
        {
            return Err(ACCESS);
        }
        identity(root)
    }

    fn validate_roots(&self, paths: &[PathBuf]) -> Result<Vec<FolderLink>> {
        let mut roots = Vec::new();
        for path in paths {
            let fingerprint = self.validate_root(path)?;
            if !roots
                .iter()
                .any(|r: &FolderLink| r.fingerprint == fingerprint)
            {
                roots.push(FolderLink {
                    path: path.to_str().ok_or(ACCESS)?.to_owned(),
                    fingerprint,
                });
            }
        }
        if roots.is_empty() {
            return Err(ACCESS);
        }
        Ok(roots)
    }

    fn link_files(
        &self,
        project: String,
        revision: i64,
        paths: &[PathBuf],
        append: bool,
    ) -> Result<Snapshot> {
        let selected = self.validate_roots(paths)?;
        let _idle = self.activity(true)?;
        let mut roots = if append {
            crate::storage::linked_roots(&self.open()?, &project)?
        } else {
            Vec::new()
        };
        let count = roots.len();
        for link in selected {
            if !roots.iter().any(|r| r.fingerprint == link.fingerprint) {
                roots.push(link);
            }
        }
        if roots.len() == count {
            return self.workspace();
        }
        self.apply(
            revision,
            Change::LinkFiles {
                project,
                roots,
                keep_rules: append,
            },
        )
    }

    fn detach_folder(&self, project: String, revision: i64, slot: usize) -> Result<Snapshot> {
        let _idle = self.activity(true)?;
        let mut roots = crate::storage::linked_roots(&self.open()?, &project)?;
        if roots.len() < 2 || !(1..=roots.len()).contains(&slot) {
            return Err(MOVED);
        }
        roots.remove(slot - 1);
        self.apply(
            revision,
            Change::LinkFiles {
                project,
                roots,
                keep_rules: true,
            },
        )
    }

    pub(crate) fn file_area(&self, project: &str) -> Result<Option<FileArea>> {
        self.file_area_at(project, 1)
    }

    pub(crate) fn file_area_at(&self, project: &str, slot: usize) -> Result<Option<FileArea>> {
        let mut db = self.open()?;
        let tx = db.transaction()?;
        let roots = crate::storage::linked_roots(&tx, project)?;
        if roots.is_empty() {
            return Ok(None);
        }
        let policy = tx.query_row("SELECT policy FROM projects WHERE id=?1", [project], |r| {
            r.get(0)
        })?;
        let (root, dir) = open_root(&roots, slot)?;
        Ok(Some(FileArea {
            dir,
            policy,
            root,
            slot,
            grant: Grant {
                roots,
                store: self.clone(),
                project: project.to_owned(),
                profile: String::new(),
                operation: String::new(),
                prompts: Default::default(),
                require_context: false,
            },
            writer: None,
            shared: None,
            seen: HashMap::new(),
            change: None,
        }))
    }
}

fn open_root(roots: &[FolderLink], slot: usize) -> Result<(PathBuf, Dir)> {
    let link = roots.get(slot.checked_sub(1).ok_or(MOVED)?).ok_or(MOVED)?;
    let path = PathBuf::from(&link.path);
    if identity(&path)? != link.fingerprint {
        return Err(MOVED);
    }
    let dir = Dir::open_ambient_dir(&path, ambient_authority()).map_err(|_| MOVED)?;
    if identity(&path)? != link.fingerprint {
        return Err(MOVED);
    }
    Ok((path, dir))
}

pub struct FileArea {
    dir: Dir,
    pub(crate) slot: usize,
    pub(crate) policy: i64,
    pub(crate) root: std::path::PathBuf,
    pub(crate) grant: Grant,
    pub(crate) writer: Option<crate::writers::Writer>,
    pub(crate) shared: Option<crate::chat::team::SharedWorker>,
    seen: HashMap<String, String>,
    pub(crate) change: Option<crate::changes::Change>,
}

pub(crate) fn allowed(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && public_name(name)
        && !name.ends_with(['.', ' '])
        && !name.contains(['\\', ':', '/'])
        && !name.chars().any(char::is_control)
        && !matches!(
            name.split('.')
                .next()
                .unwrap_or("")
                .to_ascii_uppercase()
                .as_str(),
            "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|prefix| {
            name.to_ascii_uppercase().starts_with(prefix)
                && name.as_bytes().get(3).is_some_and(u8::is_ascii_digit)
        })
}

fn public_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "auth.json"
            | "credentials"
            | "credentials.json"
            | "login data"
            | "cookies"
            | "id_rsa"
            | "id_ed25519"
            | "secrets.json"
            | "token.json"
            | "tokens.json"
    ) && ![".pem", ".key", ".pfx", ".p12", ".kdbx"]
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

impl FileArea {
    // Private copies only call run() with a relative path. The original grant
    // remains bound to the user's folder for access and revocation checks.
    pub(crate) fn in_team_copy(mut self, root: &Path) -> Result<Self> {
        self.dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(|_| MOVED)?;
        self.root = root.to_path_buf();
        self.seen.clear();
        Ok(self)
    }

    pub(crate) fn select_root(&mut self, slot: usize) -> Result<()> {
        if self.slot != slot {
            (self.root, self.dir) = open_root(&self.grant.roots, slot)?;
            self.slot = slot;
        }
        Ok(())
    }

    pub(crate) fn bind(
        &mut self,
        operation: &str,
        profile: &str,
        prompts: std::sync::Arc<Prompts>,
    ) {
        self.grant.profile = profile.to_owned();
        self.grant.operation = operation.to_owned();
        self.grant.prompts = prompts;
    }

    // A child's inspection must never refresh the parent's write precondition.
    pub(crate) async fn child_read(
        &mut self,
        call: &Value,
        stream: &tauri::ipc::Channel<crate::providers::Event>,
    ) -> (Value, Option<i64>) {
        let seen = std::mem::take(&mut self.seen);
        let result = self.call(call, stream).await;
        self.seen = seen;
        result
    }

    pub(crate) fn file_specs(full: bool) -> Value {
        let path_hint = if full {
            "Relative path with / or an absolute local path for external files the user requested. Use . for the project root."
        } else {
            "Relative path using / separators. Use . for the project root."
        };
        let tool = |name: &str, description: &str, write: bool| {
            let mut props = json!({"path":{"type":"string","description":path_hint}});
            let mut required = vec!["path"];
            if write {
                props["content"] =
                    json!({"type":"string","description":"Complete new UTF-8 content."});
                required.push("content");
            }
            json!({"type":"function","name":name,"description":description,
                "inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
        };
        json!([
            tool("project_list","List files and directories at an authorized path.",false),
            tool("project_read","Read UTF-8 text up to 512 KiB. Read first before replacing an existing file. Not for video or binary files.",false),
            tool("project_mkdir","Create a single directory under an existing authorized directory.",false),
            tool("project_delete","Delete one previously read text file or an empty directory on explicit request.",false),
            tool("project_write","Create or replace a UTF-8 file at an authorized path. Use only for requested edits. Read existing files first in this turn.",true)
        ])
    }

    pub(crate) fn write_path(&self, path: &str) -> Result<PathBuf> {
        let target = Path::new(path);
        if target.is_absolute() {
            let name = target
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| allowed(n))
                .ok_or(FILE)?;
            return Ok(self.external_dir(target.parent().ok_or(FILE)?)?.join(name));
        }
        let (_, name) = self.location(path)?;
        let absolute = self.root.join(path);
        Ok(absolute
            .parent()
            .ok_or(FILE)?
            .canonicalize()
            .map_err(|_| FILE)?
            .join(name))
    }

    fn location(&self, path: &str) -> Result<(Dir, String)> {
        if path.len() > 1024 || !path.split('/').all(allowed) {
            return Err(FILE);
        }
        let mut dir = self.dir.try_clone().map_err(|_| FILE)?;
        let mut parts = path.split('/').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_none() {
                return Ok((dir, part.to_owned()));
            }
            if !dir.symlink_metadata(part).is_ok_and(|m| m.is_dir()) {
                return Err(FILE);
            }
            dir = dir.open_dir(part).map_err(|_| FILE)?;
        }
        Err(FILE)
    }

    pub(crate) fn read_picture(&self, path: &str, external: bool) -> Result<Vec<u8>> {
        use crate::agent_images::{INVALID, MAX_BYTES};
        let (dir, name) = if external {
            let path = Path::new(path);
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| allowed(n))
                .ok_or(INVALID)?;
            let dir = self.external_dir(path.parent().ok_or(INVALID)?)?;
            (
                Dir::open_ambient_dir(dir, ambient_authority()).map_err(|_| INVALID)?,
                name.to_owned(),
            )
        } else {
            self.location(path)?
        };
        if !matches!(
            name.rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase())
                .as_deref(),
            Some("png" | "jpg" | "jpeg" | "webp")
        ) || !dir
            .symlink_metadata(&name)
            .is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES as u64)
        {
            return Err(INVALID);
        }
        let mut bytes = Vec::new();
        dir.open(name)
            .map_err(|_| INVALID)?
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() > MAX_BYTES {
            return Err(INVALID);
        }
        Ok(bytes)
    }

    // Only a validated skill catalog entry may use this read-only path.
    // Never mark an installed skill as read for a later write or delete.
    pub(crate) fn read_skill_manifest(dir: &Path) -> Result<String> {
        let handle = Dir::open_ambient_dir(dir, ambient_authority()).map_err(|_| FILE)?;
        Self::read(&handle, "SKILL.md")
    }

    fn read(dir: &Dir, name: &str) -> Result<String> {
        if !dir
            .symlink_metadata(name)
            .is_ok_and(|m| m.is_file() && m.len() <= LIMIT)
        {
            return Err(FILE);
        }
        let mut data = String::new();
        dir.open(name)
            .map_err(|_| FILE)?
            .take(LIMIT + 1)
            .read_to_string(&mut data)
            .map_err(|_| FILE)?;
        if data.len() as u64 > LIMIT || data.contains('\0') {
            return Err(FILE);
        }
        Ok(data)
    }

    // Only the agent dispatcher can request an external path. Workbench and
    // other webview callers keep using the relative, capability-scoped run().
    pub(crate) fn external_dir(&self, path: &Path) -> Result<std::path::PathBuf> {
        use std::path::Component;

        if !path.is_absolute() || !self.full_access()? {
            return Err(FILE);
        }
        let mut current = std::path::PathBuf::new();
        let data = self
            .grant
            .store
            .file
            .parent()
            .ok_or(FILE)?
            .canonicalize()
            .map_err(|_| FILE)?;
        for part in path.components() {
            match part {
                #[cfg(windows)]
                Component::Prefix(prefix)
                    if matches!(prefix.kind(), std::path::Prefix::Disk(_)) => {}
                Component::RootDir => (),
                Component::Normal(name) if name.to_str().is_some_and(allowed) => (),
                _ => return Err(FILE),
            }
            current.push(part.as_os_str());
            if !matches!(part, Component::Normal(_)) {
                continue;
            }
            let meta = current.symlink_metadata().map_err(|_| FILE)?;
            if !meta.is_dir() {
                return Err(FILE);
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(FILE);
                }
            }
        }
        let canonical = path.canonicalize().map_err(|_| FILE)?;
        if canonical.starts_with(&data) {
            return Err(FILE);
        }
        Ok(canonical)
    }

    pub(crate) fn run_external(&mut self, tool: &str, path: &str, args: &Value) -> Result<String> {
        self.change = None;
        let target = Path::new(path);
        let open = |path| {
            Dir::open_ambient_dir(self.external_dir(path)?, ambient_authority()).map_err(|_| FILE)
        };
        if tool == "project_list" {
            return Self::list(open(target)?);
        }
        let name = target
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| allowed(n))
            .ok_or(FILE)?;
        let dir = open(target.parent().ok_or(FILE)?)?;
        self.operate(dir, name.to_owned(), tool, path, args)
    }

    fn list(dir: Dir) -> Result<String> {
        let mut names = vec![];
        for entry in dir.entries().map_err(|_| FILE)?.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !allowed(&name) || !(kind.is_dir() || kind.is_file()) {
                continue;
            }
            names.push(if kind.is_dir() {
                format!("{name}/")
            } else {
                name
            });
            if names.len() == 300 {
                names.push("… (limit 300)".into());
                break;
            }
        }
        names.sort();
        Ok(json!(names).to_string())
    }

    pub(crate) fn run(&mut self, tool: &str, path: &str, args: &Value) -> Result<String> {
        self.change = None;
        if tool == "project_list" {
            let dir = if path == "." {
                self.dir.try_clone().map_err(|_| FILE)?
            } else {
                let (parent, name) = self.location(path)?;
                if !parent.symlink_metadata(&name).is_ok_and(|m| m.is_dir()) {
                    return Err(FILE);
                }
                parent.open_dir(name).map_err(|_| FILE)?
            };
            return Self::list(dir);
        }
        let (dir, name) = self.location(path)?;
        self.operate(dir, name, tool, path, args)
    }

    fn operate(
        &mut self,
        dir: Dir,
        name: String,
        tool: &str,
        path: &str,
        args: &Value,
    ) -> Result<String> {
        let key = format!("{}:{path}", self.slot);
        match tool {
            "project_read" => {
                let data = Self::read(&dir, &name)?;
                self.seen.insert(key, digest(&data));
                Ok(data)
            }
            "project_mkdir" => {
                dir.create_dir(&name).map_err(|_| FILE)?;
                Ok(format!("Created {path}"))
            }
            "project_delete" => {
                let info = dir.symlink_metadata(&name).map_err(|_| FILE)?;
                if info.is_dir() {
                    dir.remove_dir(&name).map_err(|_| FILE)?;
                } else if info.is_file() {
                    let before = Self::read(&dir, &name)?;
                    if self.seen.get(&key) != Some(&digest(&before)) {
                        return Err(CHANGED);
                    }
                    dir.remove_file(&name).map_err(|_| FILE)?;
                    self.seen.remove(&key);
                    self.change = crate::changes::Change::capture(&before, "");
                } else {
                    return Err(CHANGED);
                }
                Ok(format!("Deleted {path}"))
            }
            "project_write" => {
                let content = args["content"]
                    .as_str()
                    .filter(|v| v.len() as u64 <= LIMIT && !v.contains('\0'))
                    .ok_or(FILE)?;
                let exists = match dir.symlink_metadata(&name) {
                    Ok(m) if m.is_file() => Some(m.permissions()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    _ => return Err(FILE),
                };
                let tmp = format!(".pult-{}.tmp", uuid::Uuid::new_v4());
                let mut file = dir
                    .open_with(&tmp, OpenOptions::new().create_new(true).write(true))
                    .map_err(|_| FILE)?;
                let mut before = String::new();
                let result: Result<()> = (|| {
                    file.write_all(content.as_bytes()).map_err(|_| FILE)?;
                    file.sync_all().map_err(|_| FILE)?;
                    drop(file);
                    if let Some(permissions) = exists {
                        before = Self::read(&dir, &name)?;
                        if self.seen.get(&key) != Some(&digest(&before)) {
                            return Err(CHANGED);
                        }
                        dir.set_permissions(&tmp, permissions).map_err(|_| FILE)?;
                        dir.rename(&tmp, &dir, &name).map_err(|_| FILE)?;
                    } else {
                        if self.seen.contains_key(&key) {
                            return Err(CHANGED);
                        }
                        dir.hard_link(&tmp, &dir, &name).map_err(|_| FILE)?;
                    }
                    Ok(())
                })();
                let _ = dir.remove_file(&tmp);
                result?;
                self.seen.insert(key, digest(content));
                self.change = crate::changes::Change::capture(&before, content);
                Ok(format!("Saved {path} ({} bytes)", content.len()))
            }
            _ => Err(FILE),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::providers::{Client, Config, Generation, Progress};

    pub(crate) fn fixture() -> (tempfile::TempDir, Store, std::path::PathBuf, String) {
        // Absolute paths through hidden directories are intentionally rejected.
        let dir = tempfile::Builder::new()
            .prefix("pult-files-")
            .tempdir()
            .unwrap();
        let data = dir.path().join("data");
        let project = dir.path().join("project");
        std::fs::create_dir(&data).unwrap();
        std::fs::create_dir(&project).unwrap();
        let db = Store {
            file: data.join("test.sqlite"),
            source: data.join("unused"),
        };
        let id = db.workspace().unwrap().projects[0].id.clone();
        db.link_files(id.clone(), 0, std::slice::from_ref(&project), false)
            .unwrap();
        (dir, db, project, id)
    }

    #[test]
    fn new_project_requires_a_fresh_folder_selection_and_deletion_keeps_files() {
        let (_dir, db, root, existing) = fixture();
        let pending = PendingFolder::default();
        let folder = root.join("new");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("keep.txt"), "original").unwrap();
        let other = root.join("docs");
        std::fs::create_dir(&other).unwrap();
        let picked = pending
            .stage(&db, &[folder.clone(), other.clone(), folder.clone()])
            .unwrap();
        assert_eq!(
            picked.paths,
            [folder.to_str().unwrap(), other.to_str().unwrap()]
        );
        assert!(pending
            .create(&db, 1, "New".into(), "not-selected".into())
            .is_err());
        assert!(pending
            .create(&db, 1, " ".into(), picked.token.clone())
            .is_err());
        assert_eq!(db.workspace().unwrap().projects.len(), 1);
        let created = pending
            .create(&db, 1, "New".into(), picked.token.clone())
            .unwrap();
        assert!(pending
            .create(&db, 2, "Another".into(), picked.token)
            .is_err());
        let p = created.projects.iter().find(|p| p.id != existing).unwrap();
        assert_eq!(p.files.as_deref(), folder.to_str());
        assert_eq!(p.roots, picked.paths);
        assert_eq!(db.file_area_at(&p.id, 2).unwrap().unwrap().root, other);
        assert!(created.chats.iter().any(|c| c.project == p.id));
        assert!(db.file_area(&p.id).unwrap().is_some());
        let deleted = db
            .apply(2, Change::DeleteProject { id: p.id.clone() })
            .unwrap();
        assert_eq!(deleted.projects[0].id, existing);
        assert!(db.file_area(&p.id).unwrap().is_none());
        assert_eq!(
            std::fs::read_to_string(folder.join("keep.txt")).unwrap(),
            "original"
        );
        assert!(serde_json::from_value::<Change>(json!({"type":"createLinkedProject","name":"Unauthorised","root":"arbitrary","fingerprint":"x"})).is_err());
    }

    #[tokio::test]
    async fn linked_folders_keep_independent_reads_and_checked_slots() {
        let (dir, db, root, id) = fixture();
        let other = dir.path().join("assets");
        std::fs::create_dir(&other).unwrap();
        for folder in [&root, &other] {
            std::fs::write(folder.join("shared.txt"), "same").unwrap();
        }
        let current = crate::permissions::effective(&db.open().unwrap(), &id).unwrap();
        db.change_rules(1, Some(&id), Some(&current)).unwrap();
        let linked = db
            .link_files(id.clone(), 2, &[root.clone(), other.clone()], true)
            .unwrap();
        let project = &linked.projects[0];
        assert_eq!(
            project.roots,
            [root.to_str().unwrap(), other.to_str().unwrap()]
        );
        let mut files = db.file_area(&id).unwrap().unwrap();
        files.bind("op", "codex", Default::default());
        let schema = files.specs().unwrap();
        let folder = &schema[0]["inputSchema"]["properties"]["folder"];
        assert_eq!(folder["maximum"], 2);
        assert!(folder["description"].as_str().unwrap().contains("assets"));
        let stream = tauri::ipc::Channel::new(|_| Ok(()));
        let read = json!({"tool":"project_read","arguments":{"path":"shared.txt"}});
        let read_other =
            json!({"tool":"project_read","arguments":{"folder":2,"path":"shared.txt"}});
        let write = json!({"tool":"project_write","arguments":{"folder":2,"path":"shared.txt","content":"new"}});
        assert_eq!(files.call(&read, &stream).await.0["success"], true);
        assert_eq!(files.call(&write, &stream).await.0["success"], false);
        for slot in [json!(0), json!(3), json!(-1), json!("2"), Value::Null] {
            let bad =
                json!({"tool":"project_read","arguments":{"folder":slot,"path":"shared.txt"}});
            assert_eq!(files.call(&bad, &stream).await.0["success"], false);
        }
        assert_eq!(files.call(&read_other, &stream).await.0["success"], true);
        assert_eq!(files.call(&write, &stream).await.0["success"], true);
        assert_eq!(
            files.call(&read, &stream).await.0["contentItems"][0]["text"],
            "same"
        );
        assert_eq!(
            std::fs::read_to_string(other.join("shared.txt")).unwrap(),
            "new"
        );
        assert_eq!(files.call(&json!({"tool":"project_read","arguments":{"folder":2,"path":"../project/shared.txt"}}),&stream).await.0["success"],false);
        let detached = db.detach_folder(id.clone(), linked.revision, 1).unwrap();
        assert_eq!(detached.projects[0].files.as_deref(), other.to_str());
        assert_eq!(detached.projects[0].roots.len(), 1);
        assert!(files.specs().is_err());
        assert!(db.detach_folder(id, detached.revision, 1).is_err());
    }

    #[test]
    fn only_selected_files_and_reviewed_replacements() {
        let (_dir, db, root, id) = fixture();
        let mut area = db.file_area(&id).unwrap().unwrap();
        let write = json!({"content":"new"});
        for name in [
            "../secret",
            "/outside",
            "C:/Users",
            "a\\b",
            "x:y",
            ".git/config",
            ".env",
            "CON.txt",
            "../data/test.sqlite",
        ] {
            assert!(area.run("project_write", name, &write).is_err());
        }
        area.run("project_write", "first.txt", &write).unwrap();
        assert_eq!(area.change.as_ref().unwrap().added, 1);
        let mut next = db.file_area(&id).unwrap().unwrap();
        assert!(next.run("project_write", "first.txt", &write).is_err());
        assert_eq!(
            next.run("project_read", "first.txt", &Value::Null).unwrap(),
            "new"
        );
        std::fs::write(root.join("first.txt"), "edited").unwrap();
        assert!(next.run("project_write", "first.txt", &write).is_err());
        assert!(next.change.is_none());
        assert_eq!(
            next.run("project_read", "first.txt", &Value::Null).unwrap(),
            "edited"
        );
        next.run("project_write", "first.txt", &write).unwrap();
        let change = next.change.take().unwrap();
        let patch = crate::changes::preview_change(change.id).unwrap();
        assert!(patch.contains("-edited"));
        assert!(patch.contains("+new"));
        assert_eq!(
            std::fs::read_to_string(root.join("first.txt")).unwrap(),
            "new"
        );
        next.run("project_delete", "first.txt", &Value::Null)
            .unwrap();
        assert_eq!(next.change.as_ref().unwrap().removed, 1);
        let copy = db.backup().unwrap().remove(0);
        db.restore(&copy.id, 1).unwrap();
        assert!(db.file_area(&id).unwrap().is_none());
    }

    #[tokio::test]
    #[ignore = "Uses a real ChatGPT subscription and a disposable project"]
    async fn subscription_workspace_roundtrip() {
        let (_dir, db, root, id) = fixture();
        let marker = uuid::Uuid::new_v4().simple().to_string();
        std::fs::write(root.join("source.txt"), &marker).unwrap();
        let profile = db.workspace().unwrap().profiles.remove(0);
        let config = Config::new(&profile, db.file.parent().unwrap()).unwrap();
        let mut first = Client::connect(&config, &[], false, None).await.unwrap();
        first.close(false).await;
        assert!(first.status.ready, "{}", first.status.reason);
        let model = first
            .status
            .models
            .iter()
            .find(|m| m.default)
            .unwrap_or(&first.status.models[0]);
        let generation = Generation {
            service_tier: None,
            model: model.id.clone(),
            effort: model
                .efforts
                .iter()
                .find(|e| e.as_str() == "low")
                .cloned()
                .or_else(|| model.preferred.clone()),
        };
        generation.check(&first.status).unwrap();
        let mut session: Option<String> = None;
        for (i,prompt) in [
            "Use the project tools to read source.txt, create result.txt with exactly the same contents, then read result.txt to verify it. Send one progress update before writing. Final answer only OK.",
            "With project tools, read result.txt, append a single ! to its existing content, write it and verify by reading again. Final answer only OK."
        ].iter().enumerate() {
            let mut client=Client::connect(&config,&first.status.servers,true,session.as_deref()).await.unwrap();
            client.status.authorize(&first.status.identity).unwrap();
            let mut progress=Progress{files:db.file_area(&id).unwrap(),..Default::default()};
            progress.files.as_mut().unwrap().bind("test", "codex", Default::default());
            let stream=tauri::ipc::Channel::new(|_|Ok(()));
            let started=std::time::Instant::now();
            let result=tokio::time::timeout(std::time::Duration::from_secs(120),
                client.chat(&config,session.as_deref(),prompt,&generation,&mut progress,&stream)).await.unwrap();
            client.close(result.is_err()).await;
            let (answer,thread)=result.unwrap();
            session=Some(thread);
            println!("turn {} model={} elapsed={:?} tokens={:?} steps={} answer={}",i+1,model.id,started.elapsed(),progress.tokens,progress.steps.len(),answer.chars().take(180).collect::<String>());
            assert_eq!(std::fs::read_to_string(root.join("result.txt")).unwrap().trim(),format!("{marker}{}","!".repeat(i)));
            for kind in ["read", "write"] {
                assert!(progress.steps.iter().any(|step| matches!(
                    step, crate::providers::Step::Action(action)
                    if action.kind == kind && action.status == "done"
                        && action.duration_ms.is_some() && action.detail == "result.txt"
                )), "Missing completed {kind} action for result.txt");
            }
            assert!(progress.tokens.is_some_and(|tokens|tokens>0));
        }
    }
}
