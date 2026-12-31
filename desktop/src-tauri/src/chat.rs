pub(crate) mod background;
pub(crate) mod checkpoint;
pub(crate) mod consultation;
pub(crate) mod night;
mod notice;
pub(crate) mod queue;
mod reconnect;
pub(crate) mod service;
pub(crate) mod sound;
pub(crate) mod steer;
pub(crate) mod team;
pub(crate) mod telegram;

use crate::{
    context::{Approvals, Review},
    domain::{Failure, Result, Snapshot},
    providers::{Account, Client, Config, Event, Generation, Progress},
    storage::{current_settings, permitted, Store},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::{sync::oneshot, time::timeout};

const BUSY: Failure = Failure("В этом чате уже готовится ответ.");
pub(crate) const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const LOGIN_BUSY: Failure = Failure("Дождитесь завершения входа или отправки в этом профиле.");
const VERSION: Failure =
    Failure("Версия Codex CLI изменилась. Обновите список и проверьте получателя.");
const STALE: Failure = Failure("Проверьте получателя и обновите данные профиля.");
pub(crate) const STOP: Failure = Failure("Запрос остановлен.");
const DRIFT: &str =
    "В этом профиле был другой вход. Верните прежний аккаунт или добавьте отдельный профиль.";
const UNAVAILABLE: Failure = Failure("Профиль выключен или закрыт для этого проекта.");

#[derive(Default)]
pub struct Runtime {
    pub(crate) plans: crate::plan_runs::Runs,
    pub(crate) assistants: crate::providers::assistant_api::Accounts,
    pub(crate) workers: background::Workers,
    pub(crate) prompts: Arc<crate::permissions::Prompts>,
    active: Mutex<HashMap<Slot, Running>>,
    cache: Mutex<HashMap<String, Account>>,
    inspections: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

#[derive(Clone, Deserialize, Eq, Hash, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct LocalGroup {
    id: String,
    limit: u8,
}

// One browser login at a time. Chats in other profiles remain independent.
#[derive(Clone, Eq, Hash, PartialEq)]
enum Slot {
    Login,
    Local(Option<LocalGroup>, String),
    Quick(String),
    Chat(String),
}

struct Running {
    profile: String,
    operation: String,
    stop: Option<oneshot::Sender<()>>,
    input: Option<steer::Route>,
}

pub(crate) struct Registration<'a> {
    runtime: &'a Runtime,
    slot: Slot,
}
impl Drop for Registration<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.runtime.active.lock() {
            active.remove(&self.slot);
        }
    }
}

impl Runtime {
    // Serialize CLI reads for one CODEX_HOME, including the final check before login.
    fn inspection(&self, profile: &str) -> Result<Arc<tokio::sync::Mutex<()>>> {
        Ok(self
            .inspections
            .lock()
            .map_err(|_| STALE)?
            .entry(profile.into())
            .or_default()
            .clone())
    }

    fn register(
        &self,
        slot: Slot,
        profile: &str,
        operation: &str,
    ) -> Result<(Registration<'_>, oneshot::Receiver<()>)> {
        let mut active = self.active.lock().map_err(|_| BUSY)?;
        // Ordinary chats stay exclusive. Only workers of the same bounded
        // local queue can overlap. Admission and registration share the lock.
        if let Slot::Local(group, _) = &slot {
            let limit = group.as_ref().map_or(1, |g| g.limit);
            let mut count = 0;
            for existing in active.keys() {
                if let Slot::Local(other, _) = existing {
                    count += 1;
                    if other != group || count >= limit {
                        return Err(Failure(
                            "Ollama уже занята. Дождитесь завершения локального запроса.",
                        ));
                    }
                }
            }
        }
        if active
            .get(&Slot::Login)
            .is_some_and(|r| r.profile == profile)
            || (slot == Slot::Login
                && (active.contains_key(&Slot::Login)
                    || active.values().any(|r| r.profile == profile)))
        {
            return Err(LOGIN_BUSY);
        }
        if active.contains_key(&slot) || active.values().any(|r| r.operation == operation) {
            return Err(BUSY);
        }
        let (stop, receiver) = oneshot::channel();
        active.insert(
            slot.clone(),
            Running {
                profile: profile.into(),
                operation: operation.into(),
                stop: Some(stop),
                input: None,
            },
        );
        Ok((
            Registration {
                runtime: self,
                slot,
            },
            receiver,
        ))
    }

    fn register_login(&self, profile: &str) -> Result<(Registration<'_>, oneshot::Receiver<()>)> {
        self.register(Slot::Login, profile, &format!("login:{profile}"))
    }

    pub(crate) fn register_local(
        &self,
        operation: &str,
        group: Option<LocalGroup>,
    ) -> Result<(Registration<'_>, oneshot::Receiver<()>)> {
        if group
            .as_ref()
            .is_some_and(|g| !(2..=4).contains(&g.limit) || uuid::Uuid::parse_str(&g.id).is_err())
        {
            return Err(Failure("Некорректная группа локальных задач."));
        }
        self.register(Slot::Local(group, operation.into()), "ollama", operation)
    }

    pub(crate) fn register_quick(
        &self,
        project: &str,
        profile: &str,
        operation: &str,
    ) -> Result<(Registration<'_>, oneshot::Receiver<()>)> {
        self.register(Slot::Quick(project.into()), profile, operation)
    }

    pub(crate) fn register_chat(
        &self,
        chat: &str,
        profile: &str,
        operation: &str,
    ) -> Result<(Registration<'_>, oneshot::Receiver<()>)> {
        self.register(Slot::Chat(chat.into()), profile, operation)
    }

    fn cancel(&self, operation: &str) -> Result<()> {
        let mut active = self.active.lock().map_err(|_| BUSY)?;
        if let Some(tx) = active
            .values_mut()
            .find(|r| r.operation == operation)
            .and_then(|r| r.stop.take())
        {
            let _ = tx.send(());
        }
        Ok(())
    }
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(default)]
    personal: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    helper: Option<crate::providers::checks::Helper>,
    #[serde(default)]
    subagents: bool,
    #[serde(default, rename = "maxSubagents")]
    max_subagents: Option<u8>,
    chat: String,
    generation: Generation,
    project: String,
    profile: String,
    identity: String,
    version: String,
    operation: String,
    revision: i64,
    text: String,
    #[serde(default)]
    attachments: Vec<crate::attachments::Attachment>,
    context: String,
    approval: Option<String>,
    #[serde(skip)]
    review: Option<Review>,
    fresh: bool,
}

fn message_text(text: &str) -> &str {
    if text.trim().is_empty() {
        crate::language::label(
            "Describe the attached material.",
            "Опиши прикреплённые материалы.",
            "请描述所附材料。",
        )
    } else {
        text
    }
}

impl Request {
    fn authorize_context(&mut self, approvals: &Approvals) -> Result<()> {
        if self.context.is_empty() {
            return Ok(());
        }
        let grant = approvals.take(&self.chat, self.approval.as_deref().unwrap_or_default())?;
        if grant.project != self.project
            || grant
                .memory
                .as_ref()
                .is_some_and(|m| m.model != self.generation.model)
            || grant.profile != self.profile
            || grant.identity != self.identity
            || grant.version != self.version
            || grant.fresh != self.fresh
            || grant.context != crate::providers::digest(&self.context)
        {
            return Err(Failure(
                "Контекст или получатель изменились. Подтвердите вложение заново.",
            ));
        }
        self.review = Some(grant);
        Ok(())
    }

    // A Web memory grant covers only the reviewed foreground recipient.
    fn check_delivery(&self, delegated: bool) -> Result<()> {
        if self.review.as_ref().is_some_and(|r| r.memory.is_some())
            && (delegated || self.personal || self.subagents || self.helper.is_some())
        {
            return Err(STALE);
        }
        Ok(())
    }

    fn prompt(&self) -> Result<String> {
        if self.max_subagents.is_some_and(|n| !(1..=8).contains(&n)) {
            return Err(STALE);
        }
        crate::attachments::validate(&self.attachments)?;
        if (self.text.trim().is_empty() && self.attachments.is_empty())
            || self.text.encode_utf16().count() > 32000
            || self.context.encode_utf16().count() > crate::context::MAX_SHARED_CHARS
            || uuid::Uuid::parse_str(&self.operation).is_err()
            || self.identity.is_empty()
        {
            return Err(Failure("Проверьте текст сообщения, контекст и получателя."));
        }
        let message = message_text(&self.text);
        Ok(if self.context.trim().is_empty() {
            message.to_owned()
        } else {
            format!(
                "User-approved background (quoted JSON):\n{}\n\nUser message:\n{}",
                serde_json::json!(&self.context),
                message
            )
        })
    }
}

impl Store {
    fn config(&self, id: &str) -> Result<Config> {
        let p = self
            .workspace()?
            .profiles
            .into_iter()
            .find(|p| p.id == id && p.enabled)
            .ok_or(UNAVAILABLE)?;
        let route = crate::proxy::route(&self.open()?, id)?;
        Ok(Config::new(&p, self.file.parent().ok_or(STALE)?)?.with_proxy(route))
    }

    pub(crate) fn login_config(&self, project: &str, profile: &str) -> Result<Config> {
        if !permitted(&self.open()?, project, profile, true)? {
            return Err(UNAVAILABLE);
        }
        self.config(profile)
    }

    fn bind_status(&self, id: &str, status: &mut Account) -> Result<()> {
        if status.identity.is_empty() {
            return Ok(());
        }
        let db = self.open()?;
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?1 AND identity<>?2)",
            params![id, status.identity],
            |r| r.get::<_, bool>(0),
        )? {
            status.ready = false;
            status.reason = DRIFT.into();
        }
        Ok(())
    }

    fn check_chat(&self, db: &rusqlite::Connection, r: &Request) -> Result<()> {
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chats WHERE id=?1 AND project=?2 AND archived=0 AND
              (model IS NULL OR (model=?3 AND effort IS ?4)))",
            params![r.chat, r.project, r.generation.model, r.generation.effort],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(STALE);
        }
        Ok(())
    }

    fn cursor(&self, r: &Request) -> Result<Option<String>> {
        let db = self.open()?;
        self.check_chat(&db, r)?;
        self.submitted_cursor(&db, r)
    }

    // The parent validated the selected generation at submission. A background
    // request may wait in the queue while the user picks their next model.
    fn submitted_cursor(&self, db: &rusqlite::Connection, r: &Request) -> Result<Option<String>> {
        if !permitted(db, &r.project, &r.profile, true)? {
            return Err(UNAVAILABLE);
        }
        if r.fresh {
            return Ok(None);
        }
        Ok(db
            .query_row(
                "SELECT session FROM chat_sessions WHERE chat=?1 AND profile=?2 AND identity=?3",
                params![r.chat, r.profile, r.identity],
                |row| row.get(0),
            )
            .optional()?)
    }

    // Persist a crash-safe placeholder before writing the first user byte to the CLI.
    fn begin(&self, r: &Request) -> Result<i64> {
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !permitted(&tx, &r.project, &r.profile, true)? {
            return Err(UNAVAILABLE);
        }
        if tx.execute(
            "UPDATE workspace SET revision=revision+1 WHERE id=1 AND ?1 <= revision
             AND ?1 >= (SELECT modified FROM chats WHERE id=?2 AND project=?3 AND archived=0)
             AND ?1 >= (SELECT policy FROM projects WHERE id=?3)",
            params![r.revision, r.chat, r.project],
        )? != 1
        {
            return Err(STALE);
        }
        tx.execute(
            "INSERT OR IGNORE INTO profile_logins VALUES(?1,?2)",
            params![r.profile, r.identity],
        )?;
        if !tx.query_row(
            "SELECT identity=?2 FROM profile_logins WHERE profile=?1",
            params![r.profile, r.identity],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(Failure(DRIFT));
        }
        if !r.context.is_empty() {
            r.review.as_ref().ok_or(STALE)?.check(&tx)?;
        }
        let title = if r.text.trim().is_empty() {
            r.attachments.first().ok_or(STALE)?.name().to_owned()
        } else {
            r.text.split_whitespace().collect::<Vec<_>>().join(" ")
        };
        let created = crate::storage::now_millis();
        tx.execute(
            "UPDATE chats SET modified=(SELECT revision FROM workspace), updated=?2, title=CASE WHEN title='' THEN substr(?3,1,60) ELSE title END,
             model=coalesce(model,?4),effort=CASE WHEN model IS NULL THEN ?5 ELSE effort END WHERE id=?1",
            params![r.chat, created, title, r.generation.model, r.generation.effort],
        )?;
        tx.execute(
            "INSERT INTO turns(project,profile,identity,text,context,answer,state,error,created,chat,model,effort)
            VALUES(?1,?2,?3,?4,?5,'','stopped','Запрос был прерван.',?6,?7,?8,?9)",
            params![
                r.project,
                r.profile,
                r.identity,
                r.text,
                r.context,
                created,
                r.chat,
                r.generation.model,
                r.generation.effort
            ],
        )?;
        let id = tx.last_insert_rowid();
        if !r.attachments.is_empty() {
            let previews: Vec<_> = r.attachments.iter().map(|file| file.preview()).collect();
            tx.execute(
                "INSERT INTO turn_attachments(turn,previews) VALUES(?1,?2)",
                params![id, serde_json::json!(previews).to_string()],
            )?;
        }
        if tx.execute(
            "INSERT OR IGNORE INTO operations VALUES(?1,?2)",
            params![r.operation, id],
        )? != 1
        {
            return Err(Failure("Этот запрос уже был отправлен."));
        }
        tx.execute(
            "DELETE FROM chat_sessions WHERE chat=?1 AND profile=?2 AND identity=?3",
            params![r.chat, r.profile, r.identity],
        )?;
        tx.commit()?;
        Ok(id)
    }

    #[cfg(test)]
    fn finish(&self, id: i64, outcome: &Result<(String, String)>, partial: &str) -> Result<()> {
        self.complete(
            id,
            outcome,
            &Progress {
                partial: partial.into(),
                ..Default::default()
            },
            0,
        )
    }

    fn complete(
        &self,
        id: i64,
        outcome: &Result<(String, String)>,
        progress: &Progress,
        elapsed: i64,
    ) -> Result<()> {
        let partial = progress.partial.as_str();
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (state, answer, error) = match outcome {
            Ok((answer, session)) => {
                progress.context_info.record(&tx, id, session)?;
                if let Some(memory) = &progress.memory {
                    memory.finish(&tx)?;
                }
                // A policy edit invalidates even a thread that is still answering.
                // Keep its answer, but never restore that thread's old tool set.
                tx.execute(
                    "INSERT INTO chat_sessions SELECT t.chat,t.profile,t.identity,?1,t.id
                     FROM turns t JOIN projects p ON t.project=p.id
                     WHERE t.id=?2 AND (?3 IS NULL OR p.policy=?3)",
                    params![session, id, progress.files.as_ref().map(|area| area.policy)],
                )?;
                ("done", answer.as_str(), "")
            }
            Err(e) => (
                if e.0 == STOP.0 { "stopped" } else { "failed" },
                partial,
                e.0,
            ),
        };
        if !progress.team_usage.is_empty() {
            tx.execute(
                "INSERT INTO turn_context_info(turn,session_hash,info) VALUES(?1,'',json_object('shared',json_array(),'teamUsage',json(?2)))
                 ON CONFLICT(turn) DO UPDATE SET info=json_set(info,'$.teamUsage',json(?2))",
                params![id,serde_json::json!(&progress.team_usage).to_string()],
            )?;
        }
        progress.breakdown.record(&tx, id, progress.tokens)?;
        checkpoint::details(
            &tx,
            id,
            elapsed,
            progress.tokens,
            &progress.steps,
            progress.step_offset,
            progress.checks.as_ref().and_then(|d| d.usage.as_ref()),
        )?;
        tx.execute(
            "UPDATE turns SET state=?2,answer=?3,error=?4 WHERE id=?1",
            params![id, state, answer, error],
        )?;
        tx.execute("UPDATE workspace SET revision=revision+1 WHERE id=1", [])?;
        tx.execute(
            "UPDATE chats SET modified=(SELECT revision FROM workspace)
            WHERE id=(SELECT chat FROM turns WHERE id=?1)",
            [id],
        )?;
        tx.commit()?;
        telegram::finished(self, id, state);
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    project: String,
    profile: String,
    identity: String,
    version: String,
    revision: i64,
    remember: bool,
    #[serde(default)]
    memory: Option<crate::memory::Selection>,
}

impl Store {
    fn check_selection(&self, db: &rusqlite::Connection, choice: &Selection) -> Result<()> {
        if !permitted(db, &choice.project, &choice.profile, true)? {
            return Err(UNAVAILABLE);
        }
        if !current_settings(db, choice.revision)? {
            return Err(STALE);
        }
        // Check again inside select_verified's write transaction, before a
        // stale handoff can replace the project's pinned account.
        if let Some(memory) = &choice.memory {
            memory.verify_handoff(db, &choice.project, None)?;
            if db.query_row(
                "SELECT EXISTS(SELECT 1 FROM context_blocks WHERE project=?1 AND profile=?2)",
                params![choice.project, choice.profile],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(UNAVAILABLE);
            }
        }
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?1 AND identity<>?2)",
            params![choice.profile, choice.identity],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Failure(DRIFT));
        }
        Ok(())
    }

    fn select_verified(&self, choice: &Selection, status: &Account) -> Result<Snapshot> {
        status.authorize(&choice.identity)?;
        if status.version != choice.version {
            return Err(VERSION);
        }
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check_selection(&tx, choice)?;
        if choice.remember {
            tx.execute(
                "INSERT OR IGNORE INTO profile_logins VALUES(?1,?2)",
                params![choice.profile, choice.identity],
            )?;
            tx.execute(
                "UPDATE projects SET pinned=?2 WHERE id=?1",
                params![choice.project, choice.profile],
            )?;
            tx.execute(
                "UPDATE workspace SET revision=revision+1,edited=revision+1 WHERE id=1",
                [],
            )?;
        }
        let snapshot = self.snapshot(&tx)?;
        tx.commit()?;
        Ok(snapshot)
    }
}

// Switching changes routing only. The full live check still happens before sending.
#[tauri::command]
pub async fn choose_profile(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    choice: Selection,
    approvals: State<'_, Approvals>,
) -> Result<(Snapshot, Account)> {
    state.check_selection(&state.open()?, &choice)?;
    let cached = runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .get(&choice.profile)
        .filter(|a| a.recent_for_switch(&choice.identity, &choice.version, crate::providers::now()))
        .cloned();
    let status = match cached {
        Some(account) => account,
        None => inspect_profile(state.clone(), runtime.clone(), choice.profile.clone()).await?,
    };
    let snapshot = state.select_verified(&choice, &status)?;
    approvals.revoke(&choice.project)?;
    Ok((snapshot, status))
}

async fn inspect(cfg: &Config) -> Result<Account> {
    if !cfg.installed() {
        return Ok(Account::missing_cli());
    }
    crate::providers::timing::measure("inspect_profile", async {
        let version = cfg.version().await?;
        let mut client = Client::connect(cfg, &[], false, None).await?;
        client.close(false).await;
        client.status.version = version;
        Ok::<_, Failure>(client.status)
    })
    .await
}

#[tauri::command]
pub async fn inspect_profile(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    profile: String,
) -> Result<Account> {
    inspect_cached_profile(&state, &runtime, profile).await
}

async fn inspect_cached_profile(
    state: &Store,
    runtime: &Runtime,
    profile: String,
) -> Result<Account> {
    let _guard = runtime.inspection(&profile)?.lock_owned().await;
    let cfg = state.config(&profile)?;
    let mut status = inspect(&cfg).await?;
    state.bind_status(&profile, &mut status)?;
    runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .insert(profile, status.clone());
    Ok(status)
}

fn validate_login(cached: &Account, current: &Account) -> Result<()> {
    if !cached.requires_login() || !current.requires_login() || cached.login != current.login {
        return Err(STALE);
    }
    if cached.version.is_empty() || current.version != cached.version {
        return Err(VERSION);
    }
    Ok(())
}

#[tauri::command]
pub async fn login_profile(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    profile: String,
    project: String,
    mode: crate::providers::LoginMode,
    link: Channel<String>,
) -> Result<()> {
    let _activity = state.activity(false)?;
    let cfg = state.login_config(&project, &profile)?;
    let _profile = queue::profile_guard(&state, &profile, true)?;
    let (_registration, stop) = runtime.register_login(&profile)?;
    let cached = runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .get(&profile)
        .filter(|s| s.requires_login())
        .cloned()
        .ok_or(STALE)?;
    let attempt = async {
        // The user may have signed in externally or disabled this profile since inspection.
        let _guard = runtime.inspection(&profile)?.lock_owned().await;
        let current = inspect(&cfg).await?;
        validate_login(&cached, &current)?;
        if state.login_config(&project, &profile)?.dir != cfg.dir {
            return Err(STALE);
        }
        timeout(
            LOGIN_TIMEOUT,
            crate::providers::sign_in(&cfg, &current.servers, mode, link),
        )
        .await
        .map_err(|_| Failure("За 10 минут подтверждение не пришло. Начните вход заново."))?
    };
    let result = tokio::select! {
        biased;
        _ = stop => Err(Failure("Вход остановлен. Можно повторить попытку или войти через терминал.")),
        result = attempt => result,
    };
    runtime.cache.lock().map_err(|_| STALE)?.remove(&profile);
    result
}

#[tauri::command]
pub fn cancel_turn(runtime: State<'_, Runtime>, operation: String) -> Result<()> {
    runtime.cancel(&operation)
}

async fn connect_for_send(
    runtime: &Runtime,
    cfg: &Config,
    request: &Request,
    session: Option<&str>,
) -> Result<Client> {
    let cached = runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .get(&request.profile)
        .cloned()
        .ok_or(STALE)?;
    cached.authorize(&request.identity)?;
    request.generation.check(&cached)?;
    if cached.version != request.version {
        return Err(VERSION);
    }
    if !cfg.checked_proxy {
        cfg.check_proxy().await;
    }
    if cfg.version().await? != request.version {
        return Err(VERSION);
    }
    let client = Client::connect(cfg, &cached.servers, true, session).await?;
    client.status.authorize(&request.identity)?;
    request.generation.check(&client.status)?;
    if request
        .attachments
        .iter()
        .any(|v| matches!(v, crate::attachments::Attachment::Image { .. }))
        && !client
            .status
            .models
            .iter()
            .any(|m| m.id == request.generation.model && m.images)
    {
        return Err(crate::attachments::NO_IMAGES);
    }
    Ok(client)
}

// Local Codex threads are owned by the native login, never a project or a pooled profile.
#[tauri::command]
pub async fn send_codex_thread(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Request,
    head: String,
    stream: Channel<Event>,
) -> Result<String> {
    let _activity = state.activity(false)?;
    let _profile = queue::profile_guard(&state, &request.profile, false)?;
    let id = request.chat.strip_prefix("local:").ok_or(STALE)?;
    uuid::Uuid::parse_str(id).map_err(|_| STALE)?;
    if request.profile != "codex"
        || !request.project.is_empty()
        || request.fresh
        || !request.context.is_empty()
        || request.approval.is_some()
        || head.len() > 256
    {
        return Err(STALE);
    }
    let prompt = request.prompt()?;
    let (_registration, mut stop) =
        runtime.register_chat(&request.chat, &request.profile, &request.operation)?;
    let mut cfg = state.config("codex")?;
    cfg.diagnostics = Some(stream.clone());
    if cfg.dir != Config::local_history(state.file.parent().ok_or(STALE)?)?.dir {
        return Err(Failure("Для отправки нужен стандартный каталог Codex."));
    }
    let (mut client, cwd) = tokio::select! {
        biased;
        _=&mut stop=>return Err(STOP),
        res=crate::providers::timing::measure("send_codex_thread.prepare", async {
            let mut client = connect_for_send(&runtime, &cfg, &request, Some(id)).await?;
            let cwd = crate::providers::local::prepare_reply(&mut client, id, &head).await?;
            state.config("codex")?;
            state.bind_status("codex", &mut client.status)?;
            client.status.authorize(&request.identity)?;
            Ok::<_, Failure>((client, cwd))
        })=>res?,
    };
    // Keep the original Codex project association. The CLI has already launched in
    // the isolated workdir and this turn gets no Pult file tools.
    cfg.cwd = cwd;
    let mut progress = Progress {
        inbox: Some(runtime.listen(&request, &client.status, None)?),
        attachments: request.attachments,
        ..Default::default()
    };
    let result = tokio::select! {
        biased;
        _=&mut stop=>Err(STOP),
        res = client.chat(&cfg, Some(id), &prompt, &request.generation, &mut progress, &stream) => res,
    };
    client.close(result.is_err()).await;
    sound::foreground(&state.file, result.is_ok());
    result.map(|(answer, _)| answer)
}

#[tauri::command]
pub(crate) async fn sync_shared_skills(
    state: State<'_, Store>,
    library: State<'_, crate::library::Library>,
    profile: Option<String>,
) -> Result<usize> {
    let _activity = state.activity(false)?;
    let (repaired, expected) = crate::library::repair(&state, &library).await?;
    if let Some(id) = profile.filter(|_| !expected.is_empty()) {
        let cfg = state.config(&id)?;
        if cfg.installed()
            && !crate::providers::skills::catalog(&cfg, None)
                .await?
                .includes_shared(&expected)
        {
            return Err(Failure(
                "Профиль пока не видит этот навык. Обновите список.",
            ));
        }
    }
    Ok(repaired)
}

#[tauri::command]
pub(crate) async fn codex_skills(
    state: State<'_, Store>,
    profile: String,
    change: Option<crate::providers::skills::Change>,
) -> Result<crate::providers::skills::Catalog> {
    let _activity = state.activity(false)?;
    let config = state.config(&profile)?;
    let _profile = queue::profile_guard(&state, &profile, false)?;
    crate::providers::skills::catalog(&config, change).await
}

#[tauri::command]
pub async fn send_message(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Request,
    approvals: State<'_, Approvals>,
    stream: Channel<Event>,
) -> Result<()> {
    let _activity = state.activity(false)?;
    let _profile = queue::profile_guard(&state, &request.profile, false)?;
    let _chat = queue::chat_guard(&state, &request.chat)?;
    let mut request = request;
    request.authorize_context(&approvals)?;
    let session = state.cursor(&request)?;
    let result = run_project(&state, &runtime, request, session, stream, None, None).await;
    sound::foreground(&state.file, result.is_ok());
    result
}

async fn run_project(
    state: &Store,
    runtime: &Runtime,
    mut request: Request,
    session: Option<String>,
    stream: Channel<Event>,
    background: Option<(Config, Option<(night::Mode, bool)>)>,
    mut team: Option<&mut team::Runner>,
) -> Result<()> {
    request.check_delivery(team.is_some() || background.is_some())?;
    let (checked, overnight) = background.unzip();
    let overnight = overnight.flatten();
    let started = std::time::Instant::now();
    let mut prompt = request.prompt()?;
    let (_registration, mut stop) =
        runtime.register_chat(&request.chat, &request.profile, &request.operation)?;
    let mut cfg = state.config(&request.profile)?;
    cfg.checked_proxy = checked
        .as_ref()
        .is_some_and(|earlier| earlier.same_proxy(&cfg));
    cfg.subagents = request.subagents;
    cfg.max_subagents = request.max_subagents.unwrap_or(4);
    cfg.diagnostics = Some(stream.clone());
    let mut client = tokio::select! {
        biased;
        _=&mut stop=>return Err(STOP),
        res=crate::providers::timing::measure("send_message.prepare",connect_for_send(runtime,&cfg,&request,session.as_deref()))=>res?,
    };
    if let Some(stamp) = request.review.as_ref().and_then(|r| r.stamp.clone()) {
        let project = request.project.clone();
        let db = state.clone();
        tokio::select! {
            biased;
            _=&mut stop=>return Err(STOP),
            res=tauri::async_runtime::spawn_blocking(move || db.verify_repository(&project,&stamp))=>res.map_err(|_| STALE)??,
        }
    }
    let mut progress = Progress {
        files: state.file_area(&request.project)?,
        ..Default::default()
    };
    if let Some(helper) = request.helper.take() {
        if progress.files.is_none() {
            return Err(STALE);
        }
        progress.checks = Some(crate::providers::checks::Delegate::new(
            helper,
            &runtime.assistants,
            &client.status,
            &request.identity,
            &request.version,
        )?);
    }
    if let Some(area) = &mut progress.files {
        area.bind(
            &request.operation,
            &request.profile,
            runtime.prompts.clone(),
        );
    }
    match &overnight {
        Some((night::Mode::Watch { .. }, _)) => progress.watch_quota = true,
        Some((mode @ night::Mode::Transfer { chain, .. }, _)) => {
            if client.status.windows.is_empty()
                || client.status.windows.iter().any(|w| w.left <= 0.0)
            {
                return Err(STALE);
            }
            (prompt, progress.context_info.shared) = night::pool::prompt(state, &request, chain)?;
            night::validate(state, &request, mode, true)?;
            progress.watch_quota = true;
        }
        Some((mode @ night::Mode::Resume { head, .. }, _)) => {
            if client.status.windows.is_empty()
                || client.status.windows.iter().any(|w| w.left <= 0.0)
            {
                return Err(STALE);
            }
            night::validate(state, &request, mode, true)?;
            progress.resume_head = Some(head.clone());
        }
        None => {}
    }
    // Only desktop chat and user queue requests opt in. Keep preferences out of
    // turns.text, context receipts, job payloads and verification prompts.
    if request.personal {
        progress.skills = tokio::select! {
            biased;
            _ = &mut stop => return Err(STOP),
            skills = client.skill_inputs(&cfg, &request.text) => skills?,
        };
        progress.memory = crate::personal_memory::TurnMemory::prepare(
            &state.open()?,
            &request.text,
            &request.generation.model,
            &mut prompt,
        )?;
    }
    let mut dispatcher = None;
    if let Some(runner) = team.as_ref() {
        let (link, rx) = tokio::select! {
            biased;
            _ = &mut stop => return Err(STOP),
            res = Box::pin(runner.connect(state, runtime, &client.status)) => res?,
        };
        progress.orchestrator = Some(link);
        dispatcher = Some(rx);
    }
    let id = state.begin(&request)?;
    progress.checkpoint = Some(checkpoint::Checkpoint::new(
        state.clone(),
        id,
        request.operation.clone(),
        started,
    ));
    progress.inbox = Some(runtime.listen(&request, &client.status, Some(id))?);
    if let Some(review) = request.review.take() {
        progress.context_info.shared = review.shared;
    }
    progress.attachments = std::mem::take(&mut request.attachments);
    // Keep the same thread, checkpoint and stop signal for the entire turn.
    let outcome = tokio::select! {
        biased;
        _=&mut stop=>Err(STOP),
        res = Box::pin(client.chat(&cfg, session.as_deref(), &prompt, &request.generation, &mut progress, &stream)) => res,
        _=async {
            if let (Some(runner),Some(rx))=(team.as_mut(), dispatcher) {
                // Allocate the dispatcher only on team turns. select! stores even disabled branches.
                Box::pin(runner.serve(state,runtime,rx)).await;
            }
        }, if team.is_some() => Err(STOP),
    };
    if let Some(runner) = team {
        runner.collect(id, &mut progress);
    }
    let elapsed = started.elapsed().as_millis() as i64;
    client.close(outcome.is_err()).await;
    state.complete(id, &outcome, &progress, elapsed)?;
    if let Some((mode, notify)) = &overnight {
        if outcome.is_err() && progress.exhausted.is_some() {
            night::defer(state, &request, &progress, mode, *notify)?;
        }
    }
    outcome.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn request() -> Request {
        Request {
            personal: false,
            helper: None,
            subagents: false,
            max_subagents: None,
            chat: "first".into(),
            generation: Generation {
                service_tier: None,
                model: "test".into(),
                effort: Some("low".into()),
            },
            project: "first".into(),
            profile: "codex".into(),
            identity: "A".into(),
            version: "1".into(),
            operation: uuid::Uuid::new_v4().to_string(),
            revision: 0,
            text: "hello".into(),
            attachments: vec![],
            approval: None,
            review: None,
            context: "".into(),
            fresh: false,
        }
    }
    #[test]
    fn stale_or_blocked_web_memory_cannot_pin_a_recipient() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let db = store.open().unwrap();
        db.execute(
            "INSERT INTO project_memory(project,id,version,decision,source,author,created,updated)
             VALUES('first','note','v1','summary','CSV','Web 1',1,1)",
            [],
        )
        .unwrap();
        let choice: Selection = serde_json::from_value(serde_json::json!({
            "project":"first","profile":"codex","identity":"A","version":"1",
            "remember":true,"revision":0,"memory":{
                "project":"first","model":"m","records":[{"id":"note","version":"v1"}]
            }
        }))
        .unwrap();
        let account = Account {
            identity: "A".into(),
            version: "1".into(),
            ready: true,
            ..Account::default()
        };
        store.check_selection(&db, &choice).unwrap();
        db.execute("UPDATE project_memory SET version='v2'", [])
            .unwrap();
        assert!(store.select_verified(&choice, &account).is_err());
        db.execute("UPDATE project_memory SET version='v1'", [])
            .unwrap();
        db.execute(
            "INSERT INTO context_blocks(project,profile) VALUES('first','codex')",
            [],
        )
        .unwrap();
        assert!(store.select_verified(&choice, &account).is_err());
        assert_eq!(store.workspace().unwrap().revision, 0);
        db.execute("DELETE FROM context_blocks", []).unwrap();
        assert!(store.select_verified(&choice, &account).is_ok());
    }

    #[test]
    fn project_turn_has_a_bounded_future() {
        let (_dir, db, _, _) = crate::files::tests::fixture();
        let runtime = Runtime::default();
        // Tauri wraps and moves this future before the first poll. In 0.33.0
        // it was 163 KiB, enough to overflow the Windows worker stack.
        fn size<F: std::future::Future>(_: impl FnOnce() -> F) -> usize {
            std::mem::size_of::<F>()
        }
        let bytes = size(|| {
            run_project(
                &db,
                &runtime,
                request(),
                None,
                Channel::new(|_| Ok(())),
                None,
                None,
            )
        });
        eprintln!("project turn future: {bytes} bytes");
        assert!(bytes < 32 * 1024, "project turn future uses {bytes} bytes");
    }

    #[test]
    fn reviewed_web_memory_cannot_enter_a_worker_or_include_personal_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        db.open().unwrap().execute(
            "INSERT INTO project_memory(project,id,version,decision,source,author,created,updated)
             VALUES('first','note','v1','summary','CSV','Web 1',1,1)",
            [],
        ).unwrap();
        let mut r = request();
        let tokens = Approvals::default();
        r.context = "Review\n\n[CSV · Web 1]\nsummary".into();
        let review = Review {
            project: r.project.clone(),
            chat: r.chat.clone(),
            profile: r.profile.clone(),
            identity: r.identity.clone(),
            version: r.version.clone(),
            fresh: r.fresh,
            context: r.context.clone(),
            memory: Some(
                serde_json::from_value(serde_json::json!({
                    "project":"first","model":"test","records":[{"id":"note","version":"v1"}]
                }))
                .unwrap(),
            ),
            shared: vec![],
            revision: 0,
            stamp: None,
        };
        r.approval = Some(tokens.issue(&db, review).unwrap());
        r.authorize_context(&tokens).unwrap();
        r.check_delivery(false).unwrap();
        assert!(r.check_delivery(true).is_err());
        r.personal = true;
        assert!(r.check_delivery(false).is_err());
        r.personal = false;
        r.subagents = true;
        assert!(r.check_delivery(false).is_err());
        r.subagents = false;
        db.open()
            .unwrap()
            .execute("UPDATE project_memory SET version='v2'", [])
            .unwrap();
        assert!(db.begin(&r).is_err());
        assert!(db.history("first").unwrap().is_empty());
    }

    #[test]
    fn only_the_confirmed_text_can_be_sent_to_its_original_recipient() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let tokens = Approvals::default();
        let approved = || {
            let mut r = request();
            r.context = "Reviewed".into();
            let review = Review {
                project: r.project.clone(),
                chat: r.chat.clone(),
                profile: r.profile.clone(),
                identity: r.identity.clone(),
                version: r.version.clone(),
                fresh: r.fresh,
                context: r.context.clone(),
                memory: None,
                shared: vec![],
                revision: 0,
                stamp: None,
            };
            r.approval = Some(tokens.issue(&db, review).unwrap());
            r
        };
        let mut a = approved();
        a.identity = "other".into();
        assert!(a.authorize_context(&tokens).is_err());
        let mut b = approved();
        b.context.push_str("unapproved");
        assert!(b.authorize_context(&tokens).is_err());
        assert!(db.begin(&b).is_err());
        let mut c = approved();
        c.authorize_context(&tokens).unwrap();
        assert_eq!(
            c.prompt().unwrap(),
            "User-approved background (quoted JSON):\n\"Reviewed\"\n\nUser message:\nhello"
        );
        db.begin(&c).unwrap();
        assert_eq!(db.history("first").unwrap()[0].context, "Reviewed");
    }

    #[test]
    fn stopped_turn_keeps_prior_delivery_receipts_but_not_the_cursor() {
        let (_dir, db, _, _) = crate::files::tests::fixture();
        let mut r = request();
        r.revision = db.workspace().unwrap().revision;
        let first = db.begin(&r).unwrap();
        db.finish(first, &Ok(("Answer".into(), "s1".into())), "")
            .unwrap();
        r.operation = uuid::Uuid::new_v4().to_string();
        r.revision = db.workspace().unwrap().revision;
        let second = db.begin(&r).unwrap();
        let mut progress = Progress::default();
        progress
            .context_info
            .shared
            .push(crate::context_log::Source {
                id: first,
                shortened: true,
            });
        db.complete(second, &Ok(("Next".into(), "s2".into())), &progress, 1)
            .unwrap();
        r.operation = uuid::Uuid::new_v4().to_string();
        r.revision = db.workspace().unwrap().revision;
        let third = db.begin(&r).unwrap();
        db.finish(third, &Err(STOP), "").unwrap();
        let rows = db.history(&r.chat).unwrap();
        assert!(rows
            .iter()
            .all(|t| t.cursor.is_none() && t.context_info.is_none()));
        assert_eq!(rows[1].delivered_to.as_deref(), Some("A"));
        let shared = &rows[1].timeline.as_ref().unwrap().shared;
        assert!(shared.len() == 1 && shared[0].id == first && shared[0].shortened);
        assert!(rows[2].delivered_to.is_none());
        db.open()
            .unwrap()
            .execute("UPDATE profile_logins SET identity='B'", [])
            .unwrap();
        assert!(db
            .history(&r.chat)
            .unwrap()
            .iter()
            .all(|t| t.delivered_to.is_none()));
    }

    #[test]
    fn large_handoff_survives_update_and_restore_without_resuming_a_stale_session() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("workspace.sqlite"),
            source: dir.path().join("source"),
        };
        let mut r = request();
        r.context = "history 🙂\n".repeat(10_000);
        let tokens = Approvals::default();
        let review = Review {
            project: r.project.clone(),
            chat: r.chat.clone(),
            profile: r.profile.clone(),
            identity: r.identity.clone(),
            version: r.version.clone(),
            fresh: false,
            context: r.context.clone(),
            memory: None,
            shared: vec![],
            revision: 0,
            stamp: None,
        };
        r.approval = Some(tokens.issue(&db, review).unwrap());
        r.authorize_context(&tokens).unwrap();
        let id = db.begin(&r).unwrap();
        db.finish(id, &Ok(("Answer".into(), "session".into())), "")
            .unwrap();
        drop(db.backup_for_update().unwrap());
        let copy = db.copies().unwrap().remove(0);
        let reopened = Store {
            file: db.file.clone(),
            source: db.source.clone(),
        };
        let first = reopened.history(&r.chat).unwrap().remove(0);
        assert_eq!(first.context, r.context);
        assert_eq!(first.context_info.unwrap().turns, vec![id]);
        let revision = reopened.workspace().unwrap().revision;
        reopened.restore(&copy.id, revision).unwrap();
        let restored = reopened.history(&r.chat).unwrap().remove(0);
        assert_eq!(restored.context, r.context);
        assert_eq!(restored.answer, "Answer");
        assert!(restored.cursor.is_none());
        assert!(restored.context_info.is_none());
    }

    #[tokio::test]
    async fn cancellation_is_scoped_and_registration_lives_until_cleanup() {
        let runtime = Runtime::default();
        let (a, stop_a) = runtime.register_chat("atlas", "codex", "a").unwrap();
        let (_b, mut stop_b) = runtime.register_chat("forma", "codex", "b").unwrap();
        assert!(runtime.register_chat("atlas", "codex", "c").is_err());
        runtime.cancel("a").unwrap();
        stop_a.await.unwrap();
        assert!(stop_b.try_recv().is_err());
        assert!(runtime.register_chat("atlas", "codex", "c").is_err());
        drop(a);
        assert!(runtime.register_chat("atlas", "codex", "c").is_ok());
    }

    #[tokio::test]
    async fn local_inference_is_serialized_across_panes_and_cancelled_independently() {
        let runtime = Runtime::default();
        let (guard, stopped) = runtime.register_local("local:first", None).unwrap();
        let (_cli, mut cli_stop) = runtime.register_chat("chat", "codex", "request").unwrap();
        assert!(runtime.register_local("local:second", None).is_err());
        runtime.cancel("local:first").unwrap();
        stopped.await.unwrap();
        assert!(cli_stop.try_recv().is_err());
        drop(guard);
        assert!(runtime.register_local("local:second", None).is_ok());
    }

    #[tokio::test]
    async fn local_group_limits_workers_and_cancels_only_the_selected_operation() {
        let runtime = Runtime::default();
        let pair = LocalGroup {
            id: uuid::Uuid::new_v4().to_string(),
            limit: 2,
        };
        let join = |op: &str| runtime.register_local(op, Some(pair.clone()));
        let (first, cancelled) = join("local:a").unwrap();
        let (second, mut running) = join("local:b").unwrap();
        assert!(join("local:c").is_err());
        runtime.cancel("local:a").unwrap();
        cancelled.await.unwrap();
        assert!(running.try_recv().is_err());
        assert!(join("local:c").is_err());
        drop(first);
        assert!(runtime.register_local("local:x", None).is_err());
        assert!(join("local:b").is_err());
        for group in [
            LocalGroup {
                limit: 4,
                ..pair.clone()
            },
            LocalGroup {
                id: uuid::Uuid::new_v4().to_string(),
                ..pair.clone()
            },
        ] {
            assert!(runtime.register_local("local:x", Some(group)).is_err());
        }
        assert!(join("local:c").is_ok());
        drop(second);
        for limit in [0, 1, 5] {
            assert!(runtime
                .register_local(
                    "local:x",
                    Some(LocalGroup {
                        limit,
                        ..pair.clone()
                    })
                )
                .is_err());
        }
        assert!(runtime.register_local("local:x", None).is_ok());
    }

    #[test]
    fn unrelated_edits_and_overlapping_turns_do_not_invalidate_each_other() {
        use crate::domain::Change::*;
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("live.sqlite"),
            source: dir.path().join("empty"),
        };
        let a = request();
        let snapshot = db
            .apply(
                0,
                CreateChat {
                    group: None,
                    project: "first".into(),
                },
            )
            .unwrap();
        let mut b = request();
        b.revision = snapshot.revision;
        b.chat = snapshot.chats[0].id.clone();
        b.operation = uuid::Uuid::new_v4().to_string();
        let first = db.begin(&a).unwrap();
        let other = db.begin(&b).unwrap();
        assert!(db
            .apply(
                snapshot.revision,
                ReuseChat {
                    group: None,
                    project: "first".into(),
                    id: a.chat.clone()
                }
            )
            .is_err());
        let changed = db
            .apply(
                snapshot.revision,
                RenameChat {
                    id: b.chat.clone(),
                    name: "Other".into(),
                },
            )
            .unwrap();
        assert!(db
            .apply(
                snapshot.revision,
                PinChat {
                    id: b.chat.clone(),
                    pinned: true
                }
            )
            .is_err());
        db.finish(other, &Ok(("two".into(), "thread-b".into())), "")
            .unwrap();
        db.finish(first, &Err(STOP), "one").unwrap();
        db.apply(
            changed.revision,
            PinChat {
                id: b.chat.clone(),
                pinned: true,
            },
        )
        .unwrap();
        assert_eq!(db.history(&a.chat).unwrap()[0].answer, "one");
        assert_eq!(db.history(&b.chat).unwrap()[0].answer, "two");
        assert_eq!(db.cursor(&b).unwrap().as_deref(), Some("thread-b"));
        assert!(db.cursor(&a).unwrap().is_none());
        b.operation = uuid::Uuid::new_v4().to_string();
        assert!(db.begin(&b).is_err());
    }

    #[test]
    fn changing_the_next_model_while_queued_preserves_the_submitted_generation() {
        use crate::domain::Change::SetModel;
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("empty"),
        };
        let r = request();
        assert!(db.cursor(&r).unwrap().is_none());
        let pick = |effort: &str| SetModel {
            id: r.chat.clone(),
            model: "next".into(),
            effort: Some(effort.into()),
        };
        db.apply(0, pick("medium")).unwrap();
        assert!(db.cursor(&r).is_err());
        assert!(db
            .submitted_cursor(&db.open().unwrap(), &r)
            .unwrap()
            .is_none());
        let id = db.begin(&r).unwrap();
        assert_eq!(
            db.workspace().unwrap().chats[0].model.as_deref(),
            Some("next")
        );
        db.apply(1, pick("high")).unwrap();
        db.finish(id, &Ok(("done".into(), "thread".into())), "")
            .unwrap();
        let snap = db.workspace().unwrap();
        assert_eq!(snap.chats[0].effort.as_deref(), Some("high"));
        let previous = db.history(&r.chat).unwrap().remove(0);
        assert_eq!(previous.model.as_deref(), Some("test"));
        assert_eq!(previous.effort.as_deref(), Some("low"));
        let mut next = request();
        next.revision = snap.revision;
        next.generation.model = "next".into();
        next.generation.effort = Some("high".into());
        assert_eq!(db.cursor(&next).unwrap().as_deref(), Some("thread"));
        let id = db.begin(&next).unwrap();
        db.finish(id, &Ok(("next answer".into(), "thread".into())), "")
            .unwrap();
        assert_eq!(
            db.history(&next.chat).unwrap()[1].effort.as_deref(),
            Some("high")
        );
    }

    #[test]
    fn permission_edits_during_a_turn_keep_the_answer_but_not_its_session() {
        use crate::domain::Change::LinkFiles;
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("empty"),
        };
        let mut r = request();
        let root = dir.path().join("linked");
        std::fs::create_dir(&root).unwrap();
        db.apply(
            0,
            LinkFiles {
                project: r.project.clone(),
                keep_rules: false,
                roots: vec![crate::domain::FolderLink {
                    path: root.to_string_lossy().into(),
                    fingerprint: crate::repository::identity(&root).unwrap(),
                }],
            },
        )
        .unwrap();
        r.revision = 1;
        let _active = db.activity(false).unwrap();
        let progress = Progress {
            files: db.file_area(&r.project).unwrap(),
            ..Default::default()
        };
        let id = db.begin(&r).unwrap();
        let mut rules = crate::permissions::effective(&db.open().unwrap(), &r.project).unwrap();
        rules.insert(
            crate::permissions::Right::Write,
            crate::permissions::Mode::Deny,
        );
        db.change_rules(1, None, Some(&rules)).unwrap();
        db.complete(id, &Ok(("kept".into(), "obsolete".into())), &progress, 42)
            .unwrap();
        assert_eq!(db.history(&r.chat).unwrap()[0].answer, "kept");
        assert!(db.cursor(&r).unwrap().is_none());
        let mut next = request();
        next.revision = db.workspace().unwrap().revision;
        let progress = Progress {
            files: db.file_area(&next.project).unwrap(),
            ..Default::default()
        };
        let id = db.begin(&next).unwrap();
        db.complete(id, &Ok(("second".into(), "fresh".into())), &progress, 42)
            .unwrap();
        assert_eq!(db.cursor(&next).unwrap().as_deref(), Some("fresh"));
    }

    #[test]
    fn changing_work_folder_invalidates_cursors_but_keeps_answer_details() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("absent"),
        };
        let r = request();
        let id = db.begin(&r).unwrap();
        let progress = Progress {
            steps: vec![crate::providers::Step::Note("First step".into())],
            tokens: Some(851),
            ..Default::default()
        };
        db.complete(id, &Ok(("Answer".into(), "thread".into())), &progress, 3100)
            .unwrap();
        assert!(db.cursor(&r).unwrap().is_some());
        let revision = db.workspace().unwrap().revision;
        db.apply(
            revision,
            crate::domain::Change::LinkFiles {
                project: r.project.clone(),
                keep_rules: false,
                roots: vec![crate::domain::FolderLink {
                    path: "chosen".into(),
                    fingerprint: "test".into(),
                }],
            },
        )
        .unwrap();
        assert!(db.cursor(&r).unwrap().is_none());
        let turn = db.history(&r.chat).unwrap().remove(0);
        assert_eq!(turn.answer, "Answer");
        assert_eq!(turn.elapsed, Some(3100));
        assert_eq!(turn.tokens, Some(851));
        assert_eq!(
            turn.steps,
            [crate::providers::Step::Note("First step".into())]
        );
        assert!(db.begin(&r).is_err());
    }

    #[test]
    fn old_sessions_migrate_and_new_chats_never_share_history_or_cursors() {
        use crate::domain::Change::*;
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("v2.sqlite"),
            source: dir.path().join("absent"),
        };
        let legacy = rusqlite::Connection::open(&db.file).unwrap();
        legacy
            .execute_batch(include_str!("../migrations/001_workspace.sql"))
            .unwrap();
        legacy
            .execute_batch(include_str!("../migrations/002_chat.sql"))
            .unwrap();
        legacy
            .execute_batch(
                "INSERT INTO turns VALUES(1,'first','codex','A','old','','answer','done','',7);
        INSERT INTO chat_sessions VALUES('first','codex','A','thread-a',1);
        UPDATE workspace SET revision=2;",
            )
            .unwrap();
        drop(legacy);
        let snap = db.workspace().unwrap();
        assert_eq!(snap.chats[0].title, "old");
        let a = request();
        assert_eq!(db.cursor(&a).unwrap().as_deref(), Some("thread-a"));
        db.apply(
            2,
            SetModel {
                id: "first".into(),
                model: "test".into(),
                effort: Some("low".into()),
            },
        )
        .unwrap();
        let snapshot = db
            .apply(
                3,
                CreateChat {
                    group: None,
                    project: "first".into(),
                },
            )
            .unwrap();
        let b_id = snapshot.chats[0].id.clone();
        let mut b = request();
        b.chat = b_id.clone();
        b.revision = 4;
        assert_eq!(snapshot.chats[0].model.as_deref(), Some("test"));
        assert_eq!(snapshot.chats[0].effort.as_deref(), Some("low"));
        assert!(db.cursor(&b).unwrap().is_none());
        let id = db.begin(&b).unwrap();
        db.finish(id, &Ok(("new".into(), "thread-b".into())), "")
            .unwrap();
        assert_eq!(db.history(&b_id).unwrap()[0].answer, "new");
        assert_eq!(db.history("first").unwrap().len(), 1);
        assert_eq!(db.cursor(&b).unwrap().as_deref(), Some("thread-b"));
        assert_eq!(db.cursor(&a).unwrap().as_deref(), Some("thread-a"));
        assert_eq!(db.history("first").unwrap()[0].cursor.as_deref(), Some("A"));
        assert_eq!(db.history(&b_id).unwrap()[0].cursor.as_deref(), Some("A"));
        db.apply(
            6,
            SetModel {
                id: "first".into(),
                model: "other".into(),
                effort: None,
            },
        )
        .unwrap();
        assert!(db.cursor(&a).is_err());
        assert_eq!(db.cursor(&b).unwrap().as_deref(), Some("thread-b"));
        db.apply(
            7,
            ArchiveChat {
                id: b_id.clone(),
                archived: true,
            },
        )
        .unwrap();
        assert!(db.cursor(&b).is_err());
        db.apply(
            8,
            ArchiveChat {
                id: b_id,
                archived: false,
            },
        )
        .unwrap();
        assert_eq!(db.cursor(&b).unwrap().as_deref(), Some("thread-b"));
        let snapshot = db
            .apply(
                9,
                CreateProject {
                    name: "Second project".into(),
                },
            )
            .unwrap();
        let other = snapshot
            .chats
            .iter()
            .find(|c| c.project != "first")
            .unwrap();
        assert_eq!(other.model.as_deref(), Some("other"));
        assert_eq!(other.effort, None);
        b.project = other.project.clone();
        b.revision = snapshot.revision;
        assert!(db.cursor(&b).is_err());
        assert!(db.begin(&b).is_err());
        assert_eq!(db.workspace().unwrap().revision, snapshot.revision);
    }
    #[test]
    fn personal_memory_only_commits_after_success_and_stays_out_of_transfers() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("chat.sqlite"),
        };
        let conn = db.open().unwrap();
        let original = serde_json::json!({"version":"one","epoch":"one","codex":true,
            "ollama":false,"mode":"review","entries":[{"id":"a","text":"personal preference",
                "model":null,"pending":false,"updated":1}]});
        conn.execute(
            "INSERT INTO personal_memory VALUES(1,?1,0)",
            [original.to_string()],
        )
        .unwrap();
        for success in [false, true] {
            let mut r = request();
            r.personal = true;
            r.text = "Запомни: краткие ответы".into();
            r.revision = db.workspace().unwrap().revision;
            let mut prompt = r.prompt().unwrap();
            let progress = Progress {
                memory: crate::personal_memory::TurnMemory::prepare(
                    &conn,
                    &r.text,
                    &r.generation.model,
                    &mut prompt,
                )
                .unwrap(),
                ..Default::default()
            };
            assert!(prompt.contains("personal preference"));
            assert!(!serde_json::to_string(&r)
                .unwrap()
                .contains("personal preference"));
            let id = db.begin(&r).unwrap();
            let result = if success {
                Ok(("hi".into(), "thread".into()))
            } else {
                Err(STOP)
            };
            db.complete(id, &result, &progress, 42).unwrap();
            assert_eq!(
                db.workspace().unwrap().pending_memories,
                usize::from(success)
            );
        }
        let history = serde_json::to_string(&db.history("first").unwrap()).unwrap();
        assert!(!history.contains("personal preference"));
    }

    #[test]
    fn reviewed_interruptions_belong_to_one_chat_and_only_count_after_success() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("empty"),
        };
        let tokens = Approvals::default();
        let mut sources = Vec::new();
        for failure in [Failure("connection lost"), STOP] {
            let mut r = request();
            r.revision = db.workspace().unwrap().revision;
            let id = db.begin(&r).unwrap();
            db.finish(id, &Err(failure), "partial").unwrap();
            sources.push(crate::context_log::Source {
                id,
                shortened: false,
            });
        }
        let snapshot = db
            .apply(
                db.workspace().unwrap().revision,
                crate::domain::Change::CreateChat {
                    group: None,
                    project: "first".into(),
                },
            )
            .unwrap();
        let review = |chat: &str| Review {
            memory: None,
            project: "first".into(),
            chat: chat.into(),
            profile: "codex".into(),
            identity: "A".into(),
            version: "1".into(),
            fresh: false,
            context: "Reviewed partial answer and steps".into(),
            shared: sources.clone(),
            revision: snapshot.revision,
            stamp: None,
        };
        let other = snapshot.chats.iter().find(|c| c.id != "first").unwrap();
        assert!(tokens.issue(&db, review(&other.id)).is_err());
        let mut duplicate = review("first");
        duplicate.shared.push(sources[1].clone());
        assert!(tokens.issue(&db, duplicate).is_err());
        let token = tokens.issue(&db, review("first")).unwrap();
        let mut r = request();
        r.revision = snapshot.revision;
        r.context = review("first").context;
        r.approval = Some(token);
        r.authorize_context(&tokens).unwrap();
        let id = db.begin(&r).unwrap();
        let mut progress = Progress::default();
        progress.context_info.shared = r.review.take().unwrap().shared;
        assert!(crate::context_log::active(&db.open().unwrap(), "first")
            .unwrap()
            .is_empty());
        db.complete(id, &Ok(("ok".into(), "session".into())), &progress, 1)
            .unwrap();
        let active = crate::context_log::active(&db.open().unwrap(), "first").unwrap();
        assert_eq!(active[&id].turns, vec![id]);
        assert_eq!(active[&id].shared.len(), 2);
    }

    #[test]
    fn only_a_completed_turn_can_resume_on_the_same_login() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("chat.sqlite"),
        };
        let mut r = request();
        let id = db.begin(&r).unwrap();
        assert_eq!(db.history("first").unwrap()[0].state, "stopped");
        db.finish(id, &Ok(("hi".into(), "thread".into())), "")
            .unwrap();
        r.revision = 2;
        assert!(db.begin(&r).is_err());
        assert_eq!(db.cursor(&r).unwrap().as_deref(), Some("thread"));
        r.operation = uuid::Uuid::new_v4().to_string();
        r.identity = "B".into();
        assert!(db.cursor(&r).unwrap().is_none());
        assert!(db.begin(&r).is_err());
        r.identity = "A".into();
        let id = db.begin(&r).unwrap();
        db.finish(id, &Err(STOP), "part").unwrap();
        assert!(db.cursor(&r).unwrap().is_none());
        assert_eq!(db.history("first").unwrap()[1].answer, "part");
        let source = rusqlite::Connection::open(&db.source).unwrap();
        source
            .execute_batch(include_str!("../tests/fixtures/stage0.sql"))
            .unwrap();
        db.apply(4, crate::domain::Change::Import).unwrap();
        assert_eq!(db.history("first").unwrap().len(), 2);
    }
    #[test]
    fn twenty_round_trips_keep_profiles_projects_and_cursors_independent() {
        use crate::domain::Change::*;
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("test.sqlite"),
            source: dir.path().join("unused"),
        };
        let second = db
            .apply(
                0,
                CreateProfile {
                    proxy: None,
                    provider: "codex".into(),
                    name: "B".into(),
                },
            )
            .unwrap()
            .profiles[1]
            .id
            .clone();
        let forma = db
            .apply(
                1,
                CreateProject {
                    name: "Forma".into(),
                },
            )
            .unwrap()
            .projects[1]
            .id
            .clone();
        db.apply(
            2,
            Access {
                blocked: vec![],
                project: forma.clone(),
                restricted: true,
                allowed: vec!["codex".into()],
            },
        )
        .unwrap();
        let choose = |project: &str, profile: &str, identity: &str, remember: bool| Selection {
            project: project.into(),
            profile: profile.into(),
            identity: identity.into(),
            version: "1".into(),
            revision: db.workspace().unwrap().revision,
            remember,
            memory: None,
        };
        let status = |who: &str| Account {
            identity: who.into(),
            version: "1".into(),
            ready: true,
            ..Account::default()
        };
        db.select_verified(&choose("first", "codex", "A", true), &status("A"))
            .unwrap();
        db.select_verified(&choose(&forma, "codex", "A", true), &status("A"))
            .unwrap();
        assert!(db
            .select_verified(&choose(&forma, &second, "B", false), &status("B"))
            .is_err());
        let mut a = request();
        let mut b = request();
        b.profile = second.clone();
        b.identity = "B".into();
        let mut other = request();
        other.project = forma.clone();
        other.chat = forma.clone();
        let turn = |r: &mut Request, thread: &str| {
            r.revision = db.workspace().unwrap().revision;
            r.operation = uuid::Uuid::new_v4().to_string();
            let id = db.begin(r).unwrap();
            db.finish(id, &Ok((r.identity.clone(), thread.to_string())), "")
                .unwrap();
            id
        };
        turn(&mut other, "forma-a");
        let mut seen = turn(&mut a, "atlas-a");
        for i in 0..20 {
            db.select_verified(&choose("first", &second, "B", false), &status("B"))
                .unwrap();
            if i > 0 {
                assert_eq!(db.cursor(&b).unwrap().as_deref(), Some("atlas-b"));
            }
            let moved = turn(&mut b, "atlas-b");
            let mut active = status("A");
            db.bind_status("codex", &mut active).unwrap();
            let snapshot = db
                .select_verified(&choose("first", "codex", "A", false), &active)
                .unwrap();
            let rows = db.history("first").unwrap();
            let cursors: Vec<_> = rows
                .iter()
                .filter(|t| t.cursor.as_deref() == Some("A"))
                .map(|t| t.id)
                .collect();
            assert_eq!(cursors, vec![seen]);
            assert!(moved > seen);
            assert_eq!(db.cursor(&a).unwrap().as_deref(), Some("atlas-a"));
            assert!(snapshot
                .projects
                .iter()
                .all(|p| p.pinned.as_deref() == Some("codex")));
            assert_eq!(db.cursor(&other).unwrap().as_deref(), Some("forma-a"));
            assert_eq!(db.history(&forma).unwrap().len(), 1);
            seen = turn(&mut a, "atlas-a");
        }
        let stale = choose("first", &second, "B", true);
        assert!(db.select_verified(&stale, &status("wrong")).is_err());
        let mut changed = status("B");
        changed.version = "2".into();
        assert!(db.select_verified(&stale, &changed).is_err());
        db.apply(
            stale.revision,
            Pool {
                profile: second.clone(),
                enabled: false,
            },
        )
        .unwrap();
        assert!(db.select_verified(&stale, &status("B")).is_err());
        assert!(db.cursor(&b).is_err());
        assert_eq!(
            db.workspace().unwrap().projects[0].pinned.as_deref(),
            Some("codex")
        );
    }

    #[test]
    fn login_respects_project_permissions_before_launching_the_cli() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("chat.sqlite"),
        };
        let initial = db.workspace().unwrap();
        let project = &initial.projects[0].id;
        let profile = &initial.profiles[0].id;
        assert!(db.login_config("missing", profile).is_err());
        db.open()
            .unwrap()
            .execute("UPDATE projects SET restricted=1", [])
            .unwrap();
        assert!(db.login_config(project, profile).is_err());
    }

    #[test]
    fn disabled_profile_cannot_start_login() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("chat.sqlite"),
        };
        let profile = db
            .workspace()
            .unwrap()
            .profiles
            .into_iter()
            .find(|p| p.enabled)
            .unwrap()
            .id;
        db.apply(
            0,
            crate::domain::Change::Pool {
                profile: profile.clone(),
                enabled: false,
            },
        )
        .unwrap();
        assert!(db.login_config("first", &profile).is_err());
        assert!(db.config(&profile).is_err());
        assert!(db.config("absent").is_err());
    }

    #[tokio::test]
    async fn cancelling_login_never_cancels_a_chat_or_releases_its_slot_early() {
        let runtime = Runtime::default();
        let (_chat, mut chat_stop) = runtime.register_chat("login:b", "a", "turn-1").unwrap();
        assert!(runtime.register_login("a").is_err());
        let (login, stop) = runtime.register_login("b").unwrap();
        assert!(runtime.register_login("c").is_err());
        assert!(runtime.register_login("b").is_err());
        assert!(runtime.register_chat("other", "b", "turn-2").is_err());
        let (_another, mut other_stop) = runtime.register_chat("other", "a", "turn-3").unwrap();
        runtime.cancel("login:b").unwrap();
        stop.await.unwrap();
        assert!(runtime.register_login("b").is_err());
        drop(login);
        assert!(runtime.register_login("b").is_ok());
        assert!(matches!(
            chat_stop.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert!(matches!(
            other_stop.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
    }

    #[tokio::test]
    async fn cancelling_chat_preserves_the_pending_login() {
        let runtime = Runtime::default();
        let (_login, mut login_stop) = runtime.register_login("a").unwrap();
        let (_chat, chat_stop) = runtime.register_chat("first", "b", "turn-1").unwrap();
        runtime.cancel("turn-1").unwrap();
        chat_stop.await.unwrap();
        assert!(matches!(
            login_stop.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert!(runtime.register_login("c").is_err());
    }

    #[test]
    fn login_checks_both_snapshots_and_refuses_identity_or_cli_changes() {
        let cached = Account {
            login: Some("CODEX_HOME=example codex login".into()),
            version: "1".into(),
            ..Account::default()
        };
        assert!(validate_login(&cached, &cached).is_ok());
        let mut signed_in = cached.clone();
        signed_in.identity = "existing".into();
        assert!(validate_login(&cached, &signed_in).is_err());
        assert!(validate_login(&signed_in, &cached).is_err());
        assert!(validate_login(&cached, &Account::missing_cli()).is_err());
        let mut changed = cached.clone();
        changed.version = "2".into();
        assert!(validate_login(&cached, &changed).is_err());
        changed.version = "1".into();
        changed.login = Some("different profile".into());
        assert!(validate_login(&cached, &changed).is_err());
    }

    #[test]
    fn file_only_message_keeps_preview_but_not_payload_across_backup_and_removal() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("absent"),
        };
        let mut r = request();
        r.text.clear();
        r.attachments
            .push(crate::attachments::Attachment::Document {
                name: "notes.md".into(),
                text: "private body".into(),
            });
        assert!(r.prompt().is_ok());
        let id = db.begin(&r).unwrap();
        db.finish(id, &Ok(("ok".into(), "thread".into())), "")
            .unwrap();
        let state = db.workspace().unwrap();
        assert_eq!(state.chats[0].title, "notes.md");
        let copy = db.backup().unwrap().remove(0);
        db.apply(
            state.revision,
            crate::domain::Change::DeleteChat { id: r.chat.clone() },
        )
        .unwrap();
        assert!(!db
            .open()
            .unwrap()
            .prepare("SELECT 1 FROM turn_attachments")
            .unwrap()
            .exists([])
            .unwrap());
        db.restore(&copy.id, db.workspace().unwrap().revision)
            .unwrap();
        let history = serde_json::json!(db.history(&r.chat).unwrap());
        assert_eq!(history[0]["attachments"][0]["name"], "notes.md");
        assert!(!history.to_string().contains("private body"));
    }

    #[test]
    fn empty_or_oversized_input_is_refused() {
        let mut r = request();
        assert_eq!(r.prompt().unwrap(), "hello");
        r.context = "🙂".repeat(crate::context::MAX_SHARED_CHARS / 2);
        assert!(r.prompt().unwrap().contains(&r.context));
        r.context.push('1');
        assert!(r.prompt().is_err());
        r.context.clear();
        r.text = " ".into();
        assert!(r.prompt().is_err());
    }
}

#[cfg(test)]
mod live_handoff;
