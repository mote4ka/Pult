//! Device-local Telegram bridge. Only the companion talks to Telegram after setup.
//! All changes from the bot are checked against the locally granted capabilities.
mod api;
mod commands;
mod events;
mod language;
mod limits;
mod message;
use language::Language;
use message::Message;
mod service;
#[cfg(test)]
mod tests;

use super::{queue, Request, Store};
use crate::{
    domain::{Failure, Result},
    providers::{digest, now},
};
pub(super) use commands::Permit;
pub(crate) use events::{early_failure, finished, signal};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
pub(crate) use service::{main, startup};
use std::time::Duration;
use uuid::Uuid;

const INVALID: Failure = Failure("Telegram settings changed or unavailable.");
const VERSION: &str = env!("CARGO_PKG_VERSION");
fn id() -> String {
    Uuid::new_v4().simple().to_string()
}

#[derive(Default, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Access {
    projects: Vec<String>,
    limits: bool,
    history: bool,
    control: bool,
    answers: bool,
}

const NOTICES: &[(&str, [&str; 3])] = &[
    ("done", ["Задача завершена", "Task completed", "任务完成"]),
    ("failed", ["Ошибка задачи", "Task failed", "任务失败"]),
    (
        "stopped",
        ["Задача остановлена", "Task stopped", "任务已停止"],
    ),
    (
        "permission",
        ["Запрос разрешения", "Approval needed", "需要批准"],
    ),
    (
        "schedule",
        ["Запуск по расписанию", "Scheduled start", "定时启动"],
    ),
    (
        "forecast",
        [
            "Осталось меньше часа",
            "Under an hour left",
            "剩余不足一小时",
        ],
    ),
    ("warning", ["Осталось 20%", "20% left", "剩余 20%"]),
    ("critical", ["Осталось 5%", "5% left", "剩余 5%"]),
    (
        "exhausted",
        ["Лимит исчерпан", "Quota exhausted", "额度已用完"],
    ),
    (
        "recovery",
        ["Лимит восстановлен", "Quota available again", "额度已恢复"],
    ),
    ("reset", ["Сброс лимита", "Quota reset", "额度重置"]),
    (
        "subscription",
        [
            "Подписка через 3 дня",
            "Subscription in 3 days",
            "订阅将在 3 天内到期",
        ],
    ),
];

// Telegram has its own per-chat choices, independent of desktop drafts.
#[derive(Serialize, Deserialize, Clone)]
struct ChatTarget {
    project: String,
    profile: String,
    identity: String,
    limit: Option<u8>,
}

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
struct Config {
    language: Language,
    protect: bool,
    run: String,
    version: String,
    active: bool,
    bot: String,
    owner: Option<i64>,
    candidate: Option<i64>,
    code: String,
    expires: i64,
    access: Access,
    notices: Vec<String>,
    scope: String,
    offset: i64,
    since: i64,
    project: String,
    chat: String,
    profile: String,
    identity: String,
    targets: std::collections::BTreeMap<String, ChatTarget>,
    heartbeat: i64,
    health: String,
}
impl Config {
    fn pair(&mut self) {
        self.code = id();
        self.expires = now() + 300;
        self.candidate = None;
    }
    fn target(&self, project: &str, chat: &str) -> Option<&ChatTarget> {
        self.targets.get(chat).filter(|v| v.project == project)
    }

    fn limit(&self, project: &str, chat: &str, profile: &str, identity: &str) -> Option<u8> {
        self.target(project, chat)
            .filter(|t| t.profile == profile && t.identity == identity)
            .and_then(|t| t.limit)
            .filter(|n| (1..=8).contains(n))
    }

    fn current_limit(&self) -> Option<u8> {
        self.limit(&self.project, &self.chat, &self.profile, &self.identity)
    }

    fn remember_target(&mut self, limit: Option<u8>) {
        self.targets.insert(
            self.chat.clone(),
            ChatTarget {
                project: self.project.clone(),
                profile: self.profile.clone(),
                identity: self.identity.clone(),
                limit,
            },
        );
    }

    fn reset_target(&mut self) {
        self.project.clear();
        self.chat.clear();
        self.profile.clear();
        self.identity.clear();
    }
    fn rotate(&mut self) {
        self.run = id();
        self.version = VERSION.into();
        self.since = now();
        self.heartbeat = 0;
        self.health = "starting".into();
    }
    fn matches(&self, other: &Self) -> bool {
        self.active
            && self.run == other.run
            && self.scope == other.scope
            && self.owner == other.owner
    }
    fn allowed(&self, project: &str) -> bool {
        self.active && self.owner.is_some() && self.access.projects.iter().any(|p| p == project)
    }
    fn notice(&self, name: &str) -> bool {
        self.notices.iter().any(|n| n == name)
    }
    fn running(&self) -> bool {
        self.active && self.heartbeat > 0 && (0..35).contains(&(now() - self.heartbeat))
    }
}

fn exists(store: &Store) -> bool {
    store.file.with_extension("telegram").is_file()
}
fn open(store: &Store) -> Result<Connection> {
    let db = Connection::open(store.file.with_extension("telegram"))?;
    db.busy_timeout(Duration::from_millis(800))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS bridge(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL, sealed BLOB);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, created INTEGER NOT NULL,
        project TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, UNIQUE(scope,kind,ref));
      CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY, body TEXT NOT NULL);")?;
    Ok(db)
}
fn load(db: &Connection) -> Result<Config> {
    let raw: Option<String> = db
        .query_row("SELECT body FROM bridge WHERE id=1", [], |r| r.get(0))
        .optional()?;
    match raw {
        None => Ok(Config::default()),
        Some(s) => serde_json::from_str(&s).map_err(|_| INVALID),
    }
}
fn read(store: &Store) -> Result<Config> {
    if !exists(store) {
        return Ok(Config::default());
    }
    load(&open(store)?)
}
fn update<T>(store: &Store, f: impl FnOnce(&mut Config, &Connection) -> Result<T>) -> Result<T> {
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut c = load(&tx)?;
    let out = f(&mut c, &tx)?;
    tx.execute(
        "INSERT INTO bridge(id,body) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
        [serde_json::to_string(&c).map_err(|_| INVALID)?],
    )?;
    tx.commit()?;
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    language: Language,
    protect: bool,
    bot: String,
    active: bool,
    running: bool,
    health: String,
    persistent: bool,
    owner: Option<String>,
    candidate: Option<String>,
    code: String,
    expires: i64,
    access: Access,
    notices: Vec<String>,
    scope: String,
}
impl From<Config> for View {
    fn from(c: Config) -> Self {
        let valid = c.expires > now() && c.owner.is_none() && c.active;
        Self {
            language: c.language,
            protect: c.protect,
            running: c.running(),
            active: c.active,
            health: c.health,
            bot: c.bot,
            owner: c.owner.map(|v| v.to_string()),
            candidate: c.candidate.filter(|_| valid).map(|v| v.to_string()),
            code: if valid { c.code } else { String::new() },
            expires: c.expires,
            persistent: cfg!(windows),
            access: c.access,
            notices: c.notices,
            scope: c.scope,
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    Status,
    Connect {
        token: String,
    },
    Pair,
    Confirm {
        candidate: String,
    },
    Preferences {
        scope: String,
        language: Option<Language>,
        protect: Option<bool>,
    },
    Configure {
        scope: String,
        access: Access,
        notices: Vec<String>,
    },
    Stop,
    Start,
    Forget,
}
pub(crate) fn before_restore(store: &Store) -> Result<()> {
    if !exists(store) {
        return Ok(());
    }
    update(store, |c, db| {
        c.access = Access::default();
        c.targets.clear();
        c.scope = id();
        c.reset_target();
        clear(db)
    })
}
fn clear(db: &Connection) -> Result<()> {
    db.execute_batch("DELETE FROM events; DELETE FROM observations;")?;
    Ok(())
}
fn apply(store: &Store, action: Action) -> Result<()> {
    let projects = if let Action::Configure { .. } = action {
        Some(store.workspace()?.projects)
    } else {
        None
    };
    update(store, |c, db| {
        match action {
            Action::Pair if c.active && c.owner.is_none() => c.pair(),
            Action::Confirm { candidate }
                if c.active
                    && c.owner.is_none()
                    && c.expires > now()
                    && c.candidate.is_some_and(|v| v.to_string() == candidate) =>
            {
                c.targets.clear();
                c.owner = c.candidate.take();
                c.code.clear();
                c.expires = 0;
                c.scope = id();
                c.since = now();
                clear(db)?;
                events::enqueue(db, c, "", "paired", &c.scope)?;
            }
            Action::Preferences {
                scope,
                language,
                protect,
            } if !c.bot.is_empty() && c.scope == scope => {
                if let Some(lang) = language {
                    c.language = lang;
                }
                if let Some(enabled) = protect {
                    c.protect = enabled;
                }
            }
            Action::Configure {
                scope,
                access,
                notices,
            } if c.owner.is_some() && scope == c.scope => {
                let list = projects.ok_or(INVALID)?;
                if access.projects.len() > list.len()
                    || !access
                        .projects
                        .iter()
                        .all(|v| list.iter().any(|p| p.id == *v))
                    || notices.len() > NOTICES.len()
                    || !notices.iter().all(|n| NOTICES.iter().any(|(v, _)| n == v))
                {
                    return Err(INVALID);
                }
                if access != c.access {
                    c.reset_target();
                    c.targets
                        .retain(|_, t| access.control && access.projects.contains(&t.project));
                    c.scope = id();
                    c.since = now();
                    clear(db)?;
                }
                c.access = access;
                c.notices = notices;
            }
            Action::Stop => {
                c.active = false;
                c.rotate();
                c.health = "stopped".into();
                c.targets.clear();
                c.code.clear();
                c.expires = 0;
                c.candidate = None;
                c.reset_target();
                clear(db)?;
            }
            Action::Forget => {
                *c = Config::default();
                clear(db)?;
                db.execute("UPDATE bridge SET sealed=NULL", [])?;
            }
            _ => return Err(INVALID),
        }
        Ok(())
    })
}

#[tauri::command]
pub(crate) async fn telegram(state: tauri::State<'_, Store>, action: Action) -> Result<View> {
    let store = state.inner().clone();
    let _guard = store.activity(false)?;
    match action {
        Action::Status => (),
        Action::Connect { token } => {
            let token = token.trim().to_owned();
            let api = api::Api::new(token.clone())?;
            let bot = api.verify().await?;
            service::connect(&store, token, bot)?;
        }
        Action::Start => service::restart(&store)?,
        other => apply(&store, other)?,
    }
    Ok(read(&store)?.into())
}
