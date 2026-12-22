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
        matches!(
            self,
            Terminal | Install | Build | GitWrite | GitPublish | GithubRead | GithubWrite | Mcp
        )
    }

    fn remember(self) -> bool {
        matches!(self, Read | Write | GitRead)
    }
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
    fn change_rules(
        &self,
        revision: i64,
        project: Option<&str>,
        rules: Option<&Rules>,
    ) -> Result<Snapshot> {
        let _idle = self.activity(true)?;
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
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
    let snapshot = state.workspace()?;
    let target = match project.as_deref() {
        Some(id) => snapshot
            .projects
            .iter()
            .find(|p| p.id == id)
            .and_then(|p| p.files.as_deref())
            .ok_or(STALE)?,
        None => label(
            "All linked projects",
            "Все подключённые проекты",
            "所有关联项目",
        ),
    };
    let next = match (&project, &rules) {
        (_, Some(policy)) => policy.clone(),
        (Some(_), None) => snapshot.permissions.defaults,
        (None, None) => normal(),
    };
    validate(&next)?;
    if next.iter().any(|(key, mode)| key.host() && *mode == Allow) {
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
    }
    crate::worker(state, move |db| {
        db.change_rules(revision, project.as_deref(), rules.as_ref())
    })
    .await
}

#[derive(Clone, Serialize)]
pub struct Prompt {
    id: String,
    right: Right,
    detail: String,
    host: bool,
    remember: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Answer {
    Once,
    Always,
    Deny,
}

struct Pending {
    operation: String,
    remember: bool,
    sender: oneshot::Sender<Answer>,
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
    fn answer(&self, id: &str, operation: &str, decision: Answer) -> Result<()> {
        let mut active = self.0.lock().map_err(|_| CLOSED)?;
        let request = active.get(id).ok_or(CLOSED)?;
        if request.operation != operation || (decision == Answer::Always && !request.remember) {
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
        right: Right,
        detail: &str,
        remember: bool,
        stream: &Channel<Event>,
    ) -> Result<Answer> {
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        let _guard = Registration {
            prompts: self,
            id: id.clone(),
        };
        self.0.lock().map_err(|_| CLOSED)?.insert(
            id.clone(),
            Pending {
                operation: operation.to_owned(),
                remember,
                sender,
            },
        );
        stream
            .send(Event::Permission(Some(Prompt {
                id,
                right,
                detail: detail.to_owned(),
                host: right.host(),
                remember,
            })))
            .map_err(|_| CLOSED)?;
        let answer = tokio::time::timeout(Duration::from_secs(180), receiver).await;
        stream.send(Event::Permission(None)).map_err(|_| CLOSED)?;
        answer.map_err(|_| CLOSED)?.map_err(|_| CLOSED)
    }
}

#[tauri::command]
pub(crate) fn answer_permission(
    runtime: State<'_, crate::chat::Runtime>,
    operation: String,
    id: String,
    decision: Answer,
) -> Result<()> {
    runtime.prompts.answer(&id, &operation, decision)
}

pub(crate) struct Grant {
    pub fingerprint: String,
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
            || !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM project_files WHERE project=?1 AND fingerprint=?2)",
                params![self.project, self.fingerprint],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err(CLOSED);
        }
        effective(db, &self.project)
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
        let remember = right.remember()
            && rules[&right] == Ask
            && dependencies.iter().all(|key| rules[key] == Allow);
        let answer = self
            .prompts
            .ask(&self.operation, right, detail, remember, stream)
            .await?;
        if answer == Answer::Deny {
            return Err(CLOSED);
        }
        let mut db = self.store.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut current = self.check(&tx)?;
        if level(&current) == Deny {
            return Err(CLOSED);
        }
        if answer == Answer::Always {
            if !remember || current != rules {
                return Err(CLOSED);
            }
            current.insert(right, Allow);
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
                root: root.to_string_lossy().into(),
                fingerprint: crate::repository::identity(&root).unwrap(),
            },
        )
        .unwrap();
        (dir, db)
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
        assert_eq!(files.specs().unwrap().as_array().unwrap().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn approvals_are_single_use_bound_and_expire() {
        let prompts = Prompts::default();
        let stream = Channel::new(|_| Ok(()));
        let (choice, ()) =
            tokio::join!(prompts.ask("op", Terminal, "test", false, &stream), async {
                tokio::task::yield_now().await;
                let id = prompts.0.lock().unwrap().keys().next().unwrap().clone();
                assert!(prompts.answer(&id, "wrong", Answer::Once).is_err());
                assert!(prompts.answer(&id, "op", Answer::Always).is_err());
                prompts.answer(&id, "op", Answer::Once).unwrap();
                assert!(prompts.answer(&id, "op", Answer::Once).is_err());
            });
        assert_eq!(choice.unwrap(), Answer::Once);
        assert!(prompts
            .ask("op", Read, "file", true, &stream)
            .await
            .is_err());
        assert!(prompts.0.lock().unwrap().is_empty());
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
                    root: next.to_string_lossy().into(),
                    fingerprint: crate::repository::identity(&next).unwrap(),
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
