//! Project files are an explicit capability, independent of the Git context preview.
use crate::{
    domain::{Change, Failure, Result, Snapshot},
    permissions::{Grant, Prompts},
    providers::digest,
    repository::identity,
    storage::Store,
};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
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
    path: String,
    #[serde(skip)]
    fingerprint: String,
}

impl PendingFolder {
    fn stage(&self, db: &Store, path: &Path) -> Result<PickedFolder> {
        let picked = PickedFolder {
            token: uuid::Uuid::new_v4().to_string(),
            path: path.to_str().ok_or(ACCESS)?.to_owned(),
            fingerprint: db.validate_root(path)?,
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
        let fingerprint = db.validate_root(Path::new(&picked.path))?;
        if fingerprint != picked.fingerprint {
            return Err(MOVED);
        }
        let next = db.apply(
            revision,
            Change::CreateLinkedProject {
                name,
                root: picked.path.clone(),
                fingerprint,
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
    let Some(choice) = rfd::AsyncFileDialog::new()
        .set_title(crate::language::label(
            "Choose a working folder for the new project",
            "Выберите рабочую папку нового проекта",
            "为新项目选择工作文件夹",
        ))
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let picked = pending.inner().clone();
    crate::worker(state, move |db| picked.stage(&db, choice.path()).map(Some)).await
}

#[tauri::command]
pub async fn link_files(
    state: State<'_, Store>,
    project: String,
    revision: i64,
) -> Result<Option<Snapshot>> {
    let Some(choice) = rfd::AsyncFileDialog::new()
        .set_title(crate::language::label(
            "Connect a working folder using the default agent permissions",
            "Подключить папку с общими правами агента",
            "使用默认代理权限连接文件夹",
        ))
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let root = choice.path().to_path_buf();
    crate::worker(state, move |db| {
        db.link_files(project, revision, &root).map(Some)
    })
    .await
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

    fn link_files(&self, project: String, revision: i64, root: &Path) -> Result<Snapshot> {
        let fingerprint = self.validate_root(root)?;
        let _idle = self.activity(true)?;
        self.apply(
            revision,
            Change::LinkFiles {
                project,
                root: root.to_str().ok_or(ACCESS)?.to_owned(),
                fingerprint,
            },
        )
    }

    pub(crate) fn file_area(&self, project: &str) -> Result<Option<FileArea>> {
        let grant = self
            .open()?
            .query_row(
                "SELECT root,fingerprint FROM project_files WHERE project=?1",
                [project],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        grant
            .map(|(root, expected)| {
                let path = Path::new(&root);
                if identity(path)? != expected {
                    return Err(MOVED);
                }
                let dir = Dir::open_ambient_dir(path, ambient_authority()).map_err(|_| MOVED)?;
                if identity(path)? != expected {
                    return Err(MOVED);
                }
                Ok(FileArea {
                    dir,
                    root: path.to_owned(),
                    grant: Grant {
                        fingerprint: expected,
                        store: self.clone(),
                        project: project.to_owned(),
                        profile: String::new(),
                        operation: String::new(),
                        prompts: Default::default(),
                    },
                    seen: HashMap::new(),
                    change: None,
                })
            })
            .transpose()
    }
}

pub struct FileArea {
    dir: Dir,
    pub(crate) root: std::path::PathBuf,
    pub(crate) grant: Grant,
    seen: HashMap<String, String>,
    pub(crate) change: Option<crate::changes::Change>,
}

pub(crate) fn allowed(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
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

impl FileArea {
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

    pub(crate) fn file_specs() -> Value {
        let tool = |name: &str, description: &str, write: bool| {
            let mut props = json!({"path":{"type":"string","description":"Relative path using / separators. Use . for the project root."}});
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
            tool("project_list","List files and directories in the linked project folder.",false),
            tool("project_read","Read a UTF-8 project file. Read first before replacing an existing file.",false),
            tool("project_mkdir","Create a single directory under an existing project directory.",false),
            tool("project_delete","Delete one previously read text file or an empty directory on explicit request.",false),
            tool("project_write","Create or replace a UTF-8 file in the project folder. Use only for requested edits. Read existing files first in this turn.",true)
        ])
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
            return Ok(json!(names).to_string());
        }
        let (dir, name) = self.location(path)?;
        match tool {
            "project_read" => {
                let data = Self::read(&dir, &name)?;
                self.seen.insert(path.to_owned(), digest(&data));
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
                    if self.seen.get(path) != Some(&digest(&before)) {
                        return Err(CHANGED);
                    }
                    dir.remove_file(&name).map_err(|_| FILE)?;
                    self.seen.remove(path);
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
                        if self.seen.get(path) != Some(&digest(&before)) {
                            return Err(CHANGED);
                        }
                        dir.set_permissions(&tmp, permissions).map_err(|_| FILE)?;
                        dir.rename(&tmp, &dir, &name).map_err(|_| FILE)?;
                    } else {
                        if self.seen.contains_key(path) {
                            return Err(CHANGED);
                        }
                        dir.hard_link(&tmp, &dir, &name).map_err(|_| FILE)?;
                    }
                    Ok(())
                })();
                let _ = dir.remove_file(&tmp);
                result?;
                self.seen.insert(path.to_owned(), digest(content));
                self.change = crate::changes::Change::capture(&before, content);
                Ok(format!("Saved {path} ({} bytes)", content.len()))
            }
            _ => Err(FILE),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{Client, Config, Generation, Progress};

    fn fixture() -> (tempfile::TempDir, Store, std::path::PathBuf, String) {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let project = dir.path().join("project");
        std::fs::create_dir(&data).unwrap();
        std::fs::create_dir(&project).unwrap();
        let db = Store {
            file: data.join("test.sqlite"),
            source: data.join("unused"),
        };
        let id = db.workspace().unwrap().projects[0].id.clone();
        db.link_files(id.clone(), 0, &project).unwrap();
        (dir, db, project, id)
    }

    #[test]
    fn new_project_requires_a_fresh_folder_selection_and_deletion_keeps_files() {
        let (_dir, db, root, existing) = fixture();
        let pending = PendingFolder::default();
        let folder = root.join("new");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("keep.txt"), "original").unwrap();
        let picked = pending.stage(&db, &folder).unwrap();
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
