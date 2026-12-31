//! Project tools are authorized here, independently of model instructions and the webview.
use crate::{
    domain::{Failure, Result, Snapshot},
    language::label,
    providers::Event,
    storage::{current_settings, permitted, reset_project_sessions, Store},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;

const INVALID: Failure = Failure("Invalid agent permissions. Reload the workspace.");
const CLOSED: Failure = Failure("Permission denied or expired.");
const STALE: Failure = Failure("Данные изменились в другом окне. Обновите список.");

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Right {
    Read,
    Write,
    Delete,
    Outside,
    Terminal,
    Install,
    Build,
    GitRead,
    GitWrite,
    GitPublish,
    GithubRead,
    GithubWrite,
    Network,
    Mcp,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    Deny,
    Ask,
    Allow,
}

use Mode::{Allow, Ask, Deny};
use Right::{
    Build, Delete, GitPublish, GitRead, GitWrite, GithubRead, GithubWrite, Install, Mcp, Network,
    Outside, Read, Terminal, Write,
};

pub(crate) type Rules = BTreeMap<Right, Mode>;

const NORMAL: [(Right, Mode); 14] = [
    (Read, Allow),
    (Write, Allow),
    (Delete, Ask),
    (Outside, Deny),
    (Terminal, Ask),
    (Install, Ask),
    (Build, Ask),
    (GitRead, Allow),
    (GitWrite, Ask),
    (GitPublish, Ask),
    (GithubRead, Ask),
    (GithubWrite, Ask),
    (Network, Ask),
    (Mcp, Deny),
];

impl Right {
    pub(crate) fn host(self) -> bool {
        self.program_label().is_some()
    }

    fn program_label(self) -> Option<&'static str> {
        Some(match self {
            Terminal => label(
                "Other terminal commands",
                "Прочие команды терминала",
                "其他终端命令",
            ),
            Install => label(
                "Install and update packages",
                "Установка и обновление пакетов",
                "安装和更新软件包",
            ),
            Build => label(
                "Run scripts, tests and builds",
                "Скрипты, тесты и сборки",
                "脚本、测试和构建",
            ),
            GitWrite => label(
                "Stage, commit and switch branches",
                "Индекс, коммиты и ветки",
                "暂存、更改分支和提交",
            ),
            GitPublish => label(
                "Push, pull, merge and reset",
                "Push, pull, merge и reset",
                "推送、拉取、合并和重置",
            ),
            GithubRead => label(
                "Read GitHub with gh",
                "Чтение GitHub через gh",
                "通过 gh 读取 GitHub",
            ),
            GithubWrite => label(
                "Change GitHub with gh",
                "Изменения в GitHub через gh",
                "通过 gh 更改 GitHub",
            ),
            Mcp => label(
                "Start a local MCP server",
                "Запуск локального MCP-сервера",
                "启动本地 MCP 服务器",
            ),
            _ => return None,
        })
    }
}

pub(crate) fn full_access(rules: &Rules) -> bool {
    NORMAL.iter().all(|(key, _)| rules.get(key) == Some(&Allow))
}

fn normal() -> Rules {
    NORMAL.into_iter().collect()
}

fn validate(rules: &Rules) -> Result<()> {
    if rules.len() != NORMAL.len() || NORMAL.iter().any(|(key, _)| !rules.contains_key(key)) {
        return Err(INVALID);
    }
    Ok(())
}

fn decode(raw: &str) -> Result<Rules> {
    let rules = serde_json::from_str(raw).map_err(|_| INVALID)?;
    validate(&rules)?;
    Ok(rules)
}

#[derive(Debug, Serialize)]
pub struct Settings {
    defaults: Rules,
    projects: BTreeMap<String, Rules>,
    presets: BTreeMap<&'static str, Rules>,
}

fn defaults(db: &Connection) -> Result<Rules> {
    let value: Option<String> = db
        .query_row("SELECT rules FROM agent_defaults WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?;
    value.as_deref().map_or_else(|| Ok(normal()), decode)
}

pub(crate) fn effective(db: &Connection, project: &str) -> Result<Rules> {
    let value: Option<String> = db
        .query_row(
            "SELECT rules FROM agent_projects WHERE project=?1",
            [project],
            |r| r.get(0),
        )
        .optional()?;
    value.as_deref().map_or_else(|| defaults(db), decode)
}

impl Settings {
    pub(crate) fn read(db: &Connection) -> Result<Self> {
        let mut projects = BTreeMap::new();
        let mut statement = db.prepare("SELECT project,rules FROM agent_projects")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            projects.insert(row.get(0)?, decode(&row.get::<_, String>(1)?)?);
        }
        let restricted = NORMAL
            .iter()
            .map(|&(key, _)| (key, if key == Read { Allow } else { Deny }))
            .collect();
        let full = NORMAL.iter().map(|&(key, _)| (key, Allow)).collect();
        Ok(Self {
            defaults: defaults(db)?,
            projects,
            presets: BTreeMap::from([
                ("restricted", restricted),
                ("normal", normal()),
                ("full", full),
            ]),
        })
    }
}

fn set_rules(db: &Connection, project: Option<&str>, rules: Option<&Rules>) -> Result<()> {
    let raw = rules
        .map(|policy| {
            validate(policy)?;
            serde_json::to_string(policy).map_err(|_| INVALID)
        })
        .transpose()?;
    match (project, raw) {
        (Some(id), Some(json)) => {
            db.execute(
                "INSERT OR REPLACE INTO agent_projects(project,rules) VALUES(?1,?2)",
                params![id, json],
            )?;
        }
        (Some(id), None) => {
            db.execute("DELETE FROM agent_projects WHERE project=?1", [id])?;
        }
        (None, Some(json)) => {
            db.execute("INSERT OR REPLACE INTO agent_defaults VALUES(1,?1)", [json])?;
        }
        (None, None) => {
            db.execute("DELETE FROM agent_defaults", [])?;
        }
    }
    db.execute(
        "UPDATE workspace SET revision=revision+1,edited=revision+1 WHERE id=1",
        [],
    )?;
    Ok(())
}

impl Store {
    pub(crate) fn change_rules(
        &self,
        revision: i64,
        project: Option<&str>,
        rules: Option<&Rules>,
    ) -> Result<Snapshot> {
        // Share the activity lock with workers. Restore still needs exclusive access.
        let _activity = self.activity(false)?;
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !current_settings(&tx, revision)? {
            return Err(STALE);
        }
        // Codex binds its advertised dynamic tools at thread/start. Never carry a
        // thread across a change of authority. Pult history remains available.
        let affected = {
            let mut query = tx.prepare(
                "SELECT project FROM project_files WHERE project=?1 OR
                 (?1 IS NULL AND project NOT IN (SELECT project FROM agent_projects))",
            )?;
            let rows = query.query_map([project], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if project.is_some() && affected.is_empty() {
            return Err(STALE);
        }
        for id in affected {
            reset_project_sessions(&tx, &id)?;
        }
        set_rules(&tx, project, rules)?;
        let next = self.snapshot(&tx)?;
        tx.commit()?;
        Ok(next)
    }
}

#[tauri::command]
pub(crate) async fn save_permissions(
    state: State<'_, Store>,
    revision: i64,
    project: Option<String>,
    rules: Option<Rules>,
) -> Result<Snapshot> {
    let snapshot = state.workspace()?;
    let target = match project.as_deref() {
        Some(id) => snapshot
            .projects
            .iter()
            .find(|p| p.id == id)
            .filter(|p| !p.roots.is_empty())
            .map(|p| p.roots.join("\n"))
            .ok_or(STALE)?,
        None => label(
            "All linked projects",
            "Все подключённые проекты",
            "所有关联项目",
        )
        .to_owned(),
    };
    let next = match (&project, &rules) {
        (_, Some(policy)) => policy.clone(),
        (Some(_), None) => snapshot.permissions.defaults,
        (None, None) => normal(),
    };
    validate(&next)?;
    if next.iter().any(|(key, mode)| key.host() && *mode == Allow) {
        confirm_programs(&target).await?;
    }
    crate::worker(state, move |db| {
        db.change_rules(revision, project.as_deref(), rules.as_ref())
    })
    .await
}

async fn confirm_programs(target: &str) -> Result<()> {
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
    let warning = label(
            "Programs can run without approval with your OS permissions. They may change files outside the project, access the network and publish data. Only enable this for trusted code and accounts. Continue?",
            "Программы смогут запускаться без подтверждения с вашими системными правами, менять файлы вне проекта, выходить в сеть и публиковать данные. Включайте только для доверенного кода и аккаунтов. Продолжить?",
            "程序可使用你的系统权限运行，无需确认，也能更改项目外文件、访问网络或发布数据。仅适用于受信任的代码和账号。继续吗？",
        );
    let answer = AsyncMessageDialog::new()
        .set_level(MessageLevel::Warning)
        .set_title(label("Agent permissions", "Права агента", "代理权限"))
        .set_description(format!("{target}\n\n{warning}"))
        .set_buttons(MessageButtons::YesNo)
        .show()
        .await;
    if answer != MessageDialogResult::Yes {
        return Err(CLOSED);
    }
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct Prompt {
    #[serde(skip_serializing_if = "Option::is_none")]
    conflict: Option<String>,
    #[serde(rename = "onceOnly")]
    once_only: bool,
    id: String,
    right: Right,
    detail: String,
    host: bool,
    once: Vec<Right>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Answer {
    Once,
    Always,
    Deny,
}

struct Pending {
    operation: String,
    project: String,
    right: Right,
    sender: oneshot::Sender<Answer>,
    once_only: bool,
}

#[derive(Default)]
pub(crate) struct Prompts(Mutex<HashMap<String, Pending>>);

struct Registration<'a> {
    prompts: &'a Prompts,
    id: String,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.prompts.0.lock() {
            active.remove(&self.id);
        }
    }
}

impl Prompts {
    pub(crate) fn disconnect(&self, operation: &str) {
        if let Ok(mut active) = self.0.lock() {
            // Dropping the sender rejects the outstanding prompt immediately.
            active.retain(|_, pending| pending.operation != operation);
        }
    }

    // The webview can answer a prompt, never choose the project or category to grant.
    fn target(&self, id: &str, operation: &str) -> Result<(String, Right)> {
        let active = self.0.lock().map_err(|_| CLOSED)?;
        let request = active
            .get(id)
            .filter(|p| p.operation == operation)
            .ok_or(CLOSED)?;
        Ok((request.project.clone(), request.right))
    }

    fn answer(&self, id: &str, operation: &str, decision: Answer) -> Result<()> {
        let mut active = self.0.lock().map_err(|_| CLOSED)?;
        let request = active.get(id).ok_or(CLOSED)?;
        if request.operation != operation || (request.once_only && decision == Answer::Always) {
            return Err(CLOSED);
        }
        active
            .remove(id)
            .ok_or(CLOSED)?
            .sender
            .send(decision)
            .map_err(|_| CLOSED)
    }

    async fn ask(
        &self,
        operation: &str,
        project: &str,
        prompt: Prompt,
        stream: &Channel<Event>,
    ) -> Result<Answer> {
        let id = prompt.id.clone();
        let (sender, receiver) = oneshot::channel();
        let _guard = Registration {
            prompts: self,
            id: id.clone(),
        };
        self.0.lock().map_err(|_| CLOSED)?.insert(
            id.clone(),
            Pending {
                operation: operation.to_owned(),
                project: project.to_owned(),
                right: prompt.right,
                sender,
                once_only: prompt.once_only,
            },
        );
        stream
            .send(Event::Permission(Some(prompt)))
            .map_err(|_| CLOSED)?;
        let answer = tokio::time::timeout(Duration::from_secs(180), receiver).await;
        stream.send(Event::Permission(None)).map_err(|_| CLOSED)?;
        answer.map_err(|_| CLOSED)?.map_err(|_| CLOSED)
    }
}

#[tauri::command]
pub(crate) async fn answer_permission(
    state: State<'_, Store>,
    runtime: State<'_, crate::chat::Runtime>,
    operation: String,
    id: String,
    decision: Answer,
) -> Result<()> {
    if let Some(proxy) = runtime.workers.get(&operation)? {
        return proxy
            .call(crate::chat::background::Control::Permission { id, decision })
            .await;
    }
    resolve_permission(&state, &runtime, operation, id, decision).await
}

pub(crate) async fn resolve_permission(
    state: &Store,
    runtime: &crate::chat::Runtime,
    operation: String,
    id: String,
    decision: Answer,
) -> Result<()> {
    if decision == Answer::Always {
        let (project, right) = runtime.prompts.target(&id, &operation)?;
        if let Some(category) = right.program_label() {
            let folder = crate::storage::linked_roots(&state.open()?, &project)?
                .into_iter()
                .map(|link| link.path)
                .collect::<Vec<_>>()
                .join("\n");
            confirm_programs(&format!("{category}\n{folder}")).await?;
        }
    }
    // A cancelled or expired prompt cannot be consumed after the dialog closes.
    runtime.prompts.answer(&id, &operation, decision)
}

pub(crate) struct Grant {
    pub roots: Vec<crate::domain::FolderLink>,
    pub store: Store,
    pub project: String,
    pub profile: String,
    pub operation: String,
    pub prompts: Arc<Prompts>,
}

impl Grant {
    pub(crate) fn check(&self, db: &Connection) -> Result<Rules> {
        // A stale folder handle must never fall back to the defaults of a new link.
        if !permitted(db, &self.project, &self.profile, true)?
            || crate::storage::linked_roots(db, &self.project)? != self.roots
        {
            return Err(CLOSED);
        }
        effective(db, &self.project)
    }

    pub(crate) async fn confirm_wait(
        &self,
        right: Right,
        detail: String,
        other: String,
        stream: &Channel<Event>,
    ) -> Result<()> {
        let prompt = Prompt {
            conflict: Some(other),
            once_only: false,
            id: uuid::Uuid::new_v4().to_string(),
            right,
            detail,
            host: false,
            once: vec![],
        };
        crate::chat::telegram::signal(&self.store, &self.project, "permission", &prompt.id);
        match self
            .prompts
            .ask(&self.operation, &self.project, prompt, stream)
            .await?
        {
            Answer::Once => Ok(()),
            _ => Err(CLOSED),
        }
    }

    /// Exact, single-use consent for a model-generated local consultation.
    /// A broad network grant is not consent to send this specific text.
    pub(crate) async fn authorize_local_text(
        &self,
        detail: &str,
        stream: &Channel<Event>,
    ) -> Result<()> {
        if self.check(&self.store.open()?)?[&Network] == Deny {
            return Err(CLOSED);
        }
        let prompt = Prompt {
            conflict: None,
            once_only: true,
            id: uuid::Uuid::new_v4().to_string(),
            right: Network,
            detail: detail.to_owned(),
            host: false,
            once: vec![],
        };
        if self
            .prompts
            .ask(&self.operation, &self.project, prompt, stream)
            .await?
            != Answer::Once
            || self.check(&self.store.open()?)?[&Network] == Deny
        {
            return Err(CLOSED);
        }
        Ok(())
    }

    pub(crate) async fn authorize(
        &self,
        right: Right,
        dependencies: &[Right],
        detail: &str,
        stream: &Channel<Event>,
    ) -> Result<()> {
        let rules = self.check(&self.store.open()?)?;
        let level = |policy: &Rules| {
            std::iter::once(&right)
                .chain(dependencies)
                .map(|key| policy.get(key).copied().unwrap_or(Deny))
                .min()
                .unwrap_or(Deny)
        };
        match level(&rules) {
            Deny => return Err(CLOSED),
            Allow => return Ok(()),
            Ask => (),
        }
        // Only the first outstanding category is persistent. Extra requirements
        // are approved once, not silently granted to unrelated tools.
        let mut asked = std::iter::once(&right)
            .chain(dependencies)
            .copied()
            .filter(|key| rules[key] == Ask);
        let category = asked.next().ok_or(CLOSED)?;
        let prompt = Prompt {
            conflict: None,
            once_only: false,
            id: uuid::Uuid::new_v4().to_string(),
            right: category,
            detail: detail.to_owned(),
            host: right.host(),
            once: asked.collect(),
        };
        crate::chat::telegram::signal(&self.store, &self.project, "permission", &prompt.id);
        let answer = self
            .prompts
            .ask(&self.operation, &self.project, prompt, stream)
            .await?;
        if answer == Answer::Deny {
            return Err(CLOSED);
        }
        let mut db = self.store.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut current = self.check(&tx)?;
        // An open card only covers the permissions it showed. A rule that
        // switched from Allow to Ask needs a new, explicit decision.
        if level(&current) == Deny
            || std::iter::once(&right)
                .chain(dependencies)
                .any(|key| current[key] == Ask && rules[key] != Ask)
        {
            return Err(CLOSED);
        }
        if answer == Answer::Always && current[&category] == Ask {
            current.insert(category, Allow);
            set_rules(&tx, Some(&self.project), Some(&current))?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Change;

    fn fixture() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("workspace.sqlite"),
            source: dir.path().join("unused"),
        };
        let root = dir.path().join("project");
        std::fs::create_dir(&root).unwrap();
        db.apply(
            0,
            Change::LinkFiles {
                project: "first".into(),
                keep_rules: false,
                roots: vec![crate::domain::FolderLink {
                    path: root.to_string_lossy().into(),
                    fingerprint: crate::repository::identity(&root).unwrap(),
                }],
            },
        )
        .unwrap();
        (dir, db)
    }

    #[test]
    fn adding_and_removing_a_folder_retains_the_project_override() {
        let (dir, db) = fixture();
        let rules = db.workspace().unwrap().permissions.presets["restricted"].clone();
        db.change_rules(1, Some("first"), Some(&rules)).unwrap();
        let folder = dir.path().join("other");
        std::fs::create_dir(&folder).unwrap();
        let mut roots = crate::storage::linked_roots(&db.open().unwrap(), "first").unwrap();
        roots.push(crate::domain::FolderLink {
            path: folder.to_str().unwrap().to_string(),
            fingerprint: crate::repository::identity(&folder).unwrap(),
        });
        let add = db
            .apply(
                2,
                Change::LinkFiles {
                    project: "first".into(),
                    roots: roots.clone(),
                    keep_rules: true,
                },
            )
            .unwrap();
        assert_eq!(add.permissions.projects["first"], rules);
        roots.remove(0);
        let remove = db
            .apply(
                add.revision,
                Change::LinkFiles {
                    project: "first".into(),
                    roots,
                    keep_rules: true,
                },
            )
            .unwrap();
        assert_eq!(remove.permissions.projects["first"], rules);
    }

    #[test]
    fn overrides_are_device_local_and_detach_with_the_folder() {
        let (_dir, db) = fixture();
        let initial = db.workspace().unwrap().permissions;
        let limited = &initial.presets["restricted"];
        assert_eq!(initial.defaults[&Terminal], Ask);
        assert!(initial.presets["full"].values().all(|v| *v == Allow));
        assert_eq!(limited[&Write], Deny);
        assert!(db.change_rules(0, None, Some(limited)).is_err());
        assert!(db.change_rules(1, None, Some(&Rules::new())).is_err());
        db.change_rules(1, Some("first"), Some(limited)).unwrap();
        let next = db
            .change_rules(2, None, Some(&initial.presets["full"]))
            .unwrap();
        assert_eq!(next.permissions.projects["first"], *limited);
        let backup = db.backup().unwrap().remove(0);
        let unlinked = db
            .apply(
                3,
                Change::UnlinkFiles {
                    project: "first".into(),
                },
            )
            .unwrap();
        assert!(unlinked.permissions.projects.is_empty());
        db.restore(&backup.id, unlinked.revision).unwrap();
        let restored = db.workspace().unwrap();
        assert_eq!(restored.permissions.defaults, initial.defaults);
        assert!(restored.permissions.projects.is_empty());
        assert!(restored.projects[0].files.is_none());
    }

    #[tokio::test]
    async fn only_full_access_can_use_external_paths_and_revocation_is_live() {
        let (_dir, db) = fixture();
        let other = tempfile::Builder::new()
            .prefix("pult-other-")
            .tempdir()
            .unwrap();
        // macOS may put TMPDIR under /var, a symlink to /private/var.
        // Test a real directory here. The agent must still reject symlink components.
        #[cfg(unix)]
        let resolved = other.path().canonicalize().unwrap();
        #[cfg(unix)]
        let folder = resolved.as_path();
        #[cfg(not(unix))]
        let folder = other.path();
        let file = folder.join("notes with spaces.txt");
        std::fs::write(&file, "before").unwrap();
        let mut files = db.file_area("first").unwrap().unwrap();
        files.bind("op", "codex", Default::default());
        let stream = Channel::new(|_| Ok(()));
        let policy = db.workspace().unwrap().permissions;
        let list = serde_json::json!({"tool":"project_list","arguments":{"path":folder}});
        let read = serde_json::json!({"tool":"project_read","arguments":{"path":file}});
        let write =
            serde_json::json!({"tool":"project_write","arguments":{"path":file,"content":"after"}});
        let run = serde_json::json!({"tool":"project_exec","arguments":{
            "program":"rustc","args":["--version"],"cwd":folder
        }});
        let _active = db.activity(false).unwrap();
        assert_eq!(files.call(&read, &stream).await.0["success"], false);
        let mut custom = policy.defaults.clone();
        custom.insert(Outside, Allow);
        db.change_rules(1, Some("first"), Some(&custom)).unwrap();
        assert_eq!(files.call(&list, &stream).await.0["success"], false);
        assert_eq!(files.call(&run, &stream).await.0["success"], false);
        db.change_rules(2, Some("first"), Some(&policy.presets["full"]))
            .unwrap();
        assert!(files
            .specs()
            .unwrap()
            .to_string()
            .contains("absolute local"));
        assert_eq!(files.call(&list, &stream).await.0["success"], true);
        #[cfg(unix)]
        {
            let alias = folder.join("alias");
            std::os::unix::fs::symlink(folder, &alias).unwrap();
            let via_link = serde_json::json!({"tool":"project_list","arguments":{"path":alias}});
            assert_eq!(files.call(&via_link, &stream).await.0["success"], false);
        }
        // Full access does not relax the workbench, or skip the read-before-replace check.
        assert!(files
            .run("project_read", file.to_str().unwrap(), &read)
            .is_err());
        assert_eq!(files.call(&write, &stream).await.0["success"], false);
        assert_eq!(
            files.call(&read, &stream).await.0["contentItems"][0]["text"],
            "before"
        );
        assert_eq!(files.call(&write, &stream).await.0["success"], true);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");
        assert_eq!(files.call(&run, &stream).await.1, Some(0));
        for path in [
            folder.join(".."),
            folder.join(".hidden"),
            folder.join("auth.json"),
            db.file.clone(),
        ] {
            let call = serde_json::json!({"tool":"project_read","arguments":{"path":path}});
            assert_eq!(files.call(&call, &stream).await.0["success"], false);
        }
        db.change_rules(3, Some("first"), Some(&policy.presets["restricted"]))
            .unwrap();
        assert_eq!(files.call(&read, &stream).await.0["success"], false);
        assert_eq!(files.call(&write, &stream).await.0["success"], false);
        assert_eq!(files.call(&run, &stream).await.0["success"], false);
        assert!(!files
            .specs()
            .unwrap()
            .to_string()
            .contains("absolute local"));
    }

    #[tokio::test]
    async fn stale_tools_cannot_bypass_restrictions() {
        let (_dir, db) = fixture();
        let mut files = db.file_area("first").unwrap().unwrap();
        files.bind("op", "codex", Default::default());
        let initial = db.workspace().unwrap().permissions;
        db.change_rules(1, None, Some(&initial.presets["restricted"]))
            .unwrap();
        let stream = Channel::new(|_| Ok(()));
        let write = serde_json::json!({"tool":"project_write",
            "arguments":{"path":"forbidden.txt","content":"no"}});
        assert_eq!(files.call(&write, &stream).await.0["success"], false);
        assert!(!files.root.join("forbidden.txt").exists());
        let names: Vec<_> = files
            .specs()
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].clone())
            .collect();
        assert_eq!(names, ["project_list", "project_read", "project_image"]);
    }

    #[tokio::test(start_paused = true)]
    async fn local_text_consent_cannot_be_saved_or_reused() {
        let prompts = Prompts::default();
        let stream = Channel::new(|_| Ok(()));
        let prompt = Prompt {
            conflict: None,
            once_only: true,
            id: "local".into(),
            right: Network,
            detail: "only the reviewed text".into(),
            host: false,
            once: vec![],
        };
        let (choice, ()) = tokio::join!(prompts.ask("op", "first", prompt, &stream), async {
            tokio::task::yield_now().await;
            assert!(prompts.answer("local", "op", Answer::Always).is_err());
            assert!(prompts.answer("local", "another-op", Answer::Once).is_err());
            prompts.answer("local", "op", Answer::Once).unwrap();
            assert!(prompts.answer("local", "op", Answer::Once).is_err());
        });
        assert_eq!(choice.unwrap(), Answer::Once);
    }

    #[tokio::test(start_paused = true)]
    async fn cancelled_local_consent_cannot_be_approved_late() {
        let prompts = Prompts::default();
        let stream = Channel::new(|_| Ok(()));
        let prompt = Prompt {
            conflict: None,
            once_only: true,
            id: "cancel".into(),
            right: Network,
            detail: "local task".into(),
            host: false,
            once: vec![],
        };
        let (choice, ()) = tokio::join!(prompts.ask("op", "first", prompt, &stream), async {
            tokio::task::yield_now().await;
            prompts.disconnect("op");
            assert!(prompts.answer("cancel", "op", Answer::Once).is_err());
        });
        assert!(choice.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn approvals_are_single_use_bound_and_expire() {
        let prompts = Prompts::default();
        let stream = Channel::new(|_| Ok(()));
        let prompt = Prompt {
            conflict: None,
            once_only: false,
            id: "one".into(),
            right: Terminal,
            detail: "test".into(),
            host: true,
            once: vec![],
        };
        let (choice, ()) =
            tokio::join!(prompts.ask("op", "first", prompt.clone(), &stream), async {
                tokio::task::yield_now().await;
                let id = prompts.0.lock().unwrap().keys().next().unwrap().clone();
                assert!(prompts.answer(&id, "wrong", Answer::Once).is_err());
                assert!(prompts.target(&id, "wrong").is_err());
                assert_eq!(
                    prompts.target(&id, "op").unwrap(),
                    ("first".into(), Terminal)
                );
                prompts.answer(&id, "op", Answer::Once).unwrap();
                assert!(prompts.answer(&id, "op", Answer::Once).is_err());
            });
        assert_eq!(choice.unwrap(), Answer::Once);
        let before = tokio::time::Instant::now();
        let (choice, ()) =
            tokio::join!(prompts.ask("op", "first", prompt.clone(), &stream), async {
                tokio::task::yield_now().await;
                prompts.disconnect("op");
            });
        assert!(choice.is_err());
        assert_eq!(before.elapsed(), Duration::ZERO);
        assert!(prompts.ask("op", "first", prompt, &stream).await.is_err());
        assert!(prompts.0.lock().unwrap().is_empty());
        assert!(prompts.answer("one", "op", Answer::Always).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_pending_prompt_cannot_approve_a_new_requirement() {
        let (_dir, db) = fixture();
        let prompts = Arc::new(Prompts::default());
        let mut files = db.file_area("first").unwrap().unwrap();
        files.bind("op", "codex", prompts.clone());
        let stream = Channel::new(|_| Ok(()));
        let (result, ()) = tokio::join!(
            files.grant.authorize(Build, &[Write], "test", &stream),
            async {
                tokio::task::yield_now().await;
                let id = prompts.0.lock().unwrap().keys().next().unwrap().clone();
                let mut rules = normal();
                rules.insert(Write, Ask);
                db.change_rules(1, Some("first"), Some(&rules)).unwrap();
                prompts.answer(&id, "op", Answer::Always).unwrap();
            }
        );
        assert!(result.is_err());
        assert_eq!(
            db.workspace().unwrap().permissions.projects["first"][&Build],
            Ask
        );
    }

    #[tokio::test(start_paused = true)]
    async fn remember_only_the_requested_project_category_and_keep_asking_for_dependencies() {
        let (_dir, db) = fixture();
        let stream = Channel::new(|_| Ok(()));
        let prompts = Arc::new(Prompts::default());
        let mut files = db.file_area("first").unwrap().unwrap();
        files.bind("op", "codex", prompts.clone());
        let grant = &files.grant;
        let decide = async |right, answer| {
            tokio::task::yield_now().await;
            let id = prompts.0.lock().unwrap().keys().next().unwrap().clone();
            assert_eq!(prompts.target(&id, "op").unwrap().1, right);
            prompts.answer(&id, "op", answer).unwrap();
        };
        let (first, ()) = tokio::join!(
            grant.authorize(Build, &[Read, Write], "npm test", &stream),
            decide(Build, Answer::Always)
        );
        first.unwrap();
        let policy = db.workspace().unwrap().permissions;
        assert_eq!(policy.defaults[&Build], Ask);
        assert_eq!(policy.projects["first"][&Build], Allow);
        assert_eq!(policy.projects["first"][&Terminal], Ask);
        let mut reopened = db.file_area("first").unwrap().unwrap();
        reopened.bind("new", "codex", Default::default());
        reopened
            .grant
            .authorize(Build, &[Read, Write], "cargo build", &stream)
            .await
            .unwrap();
        let (install, ()) = tokio::join!(
            grant.authorize(Install, &[Network, Write], "npm install", &stream),
            decide(Install, Answer::Always)
        );
        install.unwrap();
        let (again, ()) = tokio::join!(
            grant.authorize(Install, &[Network, Write], "npm ci", &stream),
            decide(Network, Answer::Deny)
        );
        assert!(again.is_err());
        let policy = db.workspace().unwrap().permissions;
        assert_eq!(policy.projects["first"][&Network], Ask);
        assert_eq!(policy.projects["first"][&Install], Allow);
        let state = db.workspace().unwrap();
        db.change_rules(state.revision, Some("first"), None)
            .unwrap();
        let (revoked, ()) = tokio::join!(
            grant.authorize(Build, &[Read, Write], "npm test", &stream),
            decide(Build, Answer::Once)
        );
        revoked.unwrap();
        assert!(db.workspace().unwrap().permissions.projects.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_conflicting_write_can_be_declined_and_waiting_does_not_allow_stale_edits() {
        let (_dir, db) = fixture();
        let prompts = Arc::new(Prompts::default());
        let stream = Channel::new(|_| Ok(()));
        let mut one = db.file_area("first").unwrap().unwrap();
        let mut two = db.file_area("first").unwrap().unwrap();
        one.bind("first-op", "codex", prompts.clone());
        two.bind("second-op", "codex", prompts.clone());
        let path = one.root.join("shared.txt");
        std::fs::write(&path, "original").unwrap();
        let read = serde_json::json!({"tool":"project_read","arguments":{"path":"shared.txt"}});
        let write = |text| {
            serde_json::json!({"tool":"project_write",
            "arguments":{"path":"shared.txt","content":text}})
        };
        assert_eq!(one.call(&read, &stream).await.0["success"], true);
        assert_eq!(two.call(&read, &stream).await.0["success"], true);
        assert_eq!(one.call(&write("first"), &stream).await.0["success"], true);
        let pending = write("second");
        let decide = async |answer| {
            tokio::task::yield_now().await;
            let id = prompts.0.lock().unwrap().keys().next().unwrap().clone();
            assert!(prompts.target(&id, "first-op").is_err());
            prompts.answer(&id, "second-op", answer).unwrap();
        };
        let (denied, ()) = tokio::join!(two.call(&pending, &stream), decide(Answer::Deny));
        assert_eq!(denied.0["success"], false);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "first");
        let (stale, ()) = tokio::join!(two.call(&pending, &stream), async {
            decide(Answer::Once).await;
            tokio::time::sleep(Duration::from_secs(1)).await;
            drop(one);
        });
        assert_eq!(stale.0["success"], false);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "first");
        assert_eq!(two.call(&read, &stream).await.0["success"], true);
        assert_eq!(two.call(&pending, &stream).await.0["success"], true);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "second");
    }

    #[tokio::test]
    async fn stale_folder_handles_lose_access_on_relink_and_detach() {
        let (dir, db) = fixture();
        let stream = Channel::new(|_| Ok(()));
        let write = serde_json::json!({"tool":"project_write",
            "arguments":{"path":"probe.txt","content":"new"}});
        let mut old = db.file_area("first").unwrap().unwrap();
        old.bind("op", "codex", Default::default());
        let restricted = db.workspace().unwrap().permissions.presets["restricted"].clone();
        db.change_rules(1, Some("first"), Some(&restricted))
            .unwrap();
        let next = dir.path().join("replacement");
        std::fs::create_dir(&next).unwrap();
        let linked = db
            .apply(
                2,
                Change::LinkFiles {
                    project: "first".into(),
                    keep_rules: false,
                    roots: vec![crate::domain::FolderLink {
                        path: next.to_string_lossy().into(),
                        fingerprint: crate::repository::identity(&next).unwrap(),
                    }],
                },
            )
            .unwrap();
        assert!(linked.permissions.projects.is_empty());
        assert!(old.specs().is_err());
        assert_eq!(old.call(&write, &stream).await.0["success"], false);
        assert!(!old.root.join("probe.txt").exists());
        let mut current = db.file_area("first").unwrap().unwrap();
        current.bind("op2", "codex", Default::default());
        assert_eq!(current.call(&write, &stream).await.0["success"], true);
        db.apply(
            3,
            Change::UnlinkFiles {
                project: "first".into(),
            },
        )
        .unwrap();
        let read = serde_json::json!({"tool":"project_read","arguments":{"path":"probe.txt"}});
        assert_eq!(current.call(&read, &stream).await.0["success"], false);
    }
}
