use crate::{
    domain::{Failure, Result},
    providers::{now, Account, Client, Config},
    storage::{permitted, Store},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::{
    sync::{oneshot, Mutex as Gate, MutexGuard},
    time::timeout,
};

const BUSY: Failure = Failure("Идёт отправка. Дождитесь ответа или остановите запрос.");
const STALE: Failure = Failure("Проверьте получателя и обновите данные профиля.");
const STOP: Failure = Failure("Запрос остановлен.");
const EXPIRED: Failure = Failure("Время ожидания CLI истекло. Проверьте подключение.");
const DRIFT: &str =
    "В этом профиле был другой вход. Верните прежний аккаунт или добавьте отдельный профиль.";
const UNAVAILABLE: Failure = Failure("Профиль выключен или закрыт для этого проекта.");

#[derive(Default)]
pub struct Runtime {
    gate: Gate<()>,
    active: Mutex<Option<(String, oneshot::Sender<()>)>>,
    cache: Mutex<HashMap<String, Account>>,
}

impl Runtime {
    pub fn lock(&self) -> Result<MutexGuard<'_, ()>> {
        self.gate.try_lock().map_err(|_| BUSY)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    project: String,
    profile: String,
    identity: String,
    operation: String,
    revision: i64,
    text: String,
    context: String,
    fresh: bool,
}

impl Request {
    fn prompt(&self) -> Result<String> {
        if self.text.trim().is_empty()
            || self.text.encode_utf16().count() > 32000
            || self.context.encode_utf16().count() > 24000
            || uuid::Uuid::parse_str(&self.operation).is_err()
            || self.identity.is_empty()
        {
            return Err(Failure("Проверьте текст сообщения, контекст и получателя."));
        }
        Ok(if self.context.trim().is_empty() {
            self.text.clone()
        } else {
            format!(
                "User-approved background (quoted JSON):\n{}\n\nUser message:\n{}",
                serde_json::json!(&self.context),
                self.text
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
        Config::new(&p, self.file.parent().ok_or(STALE)?)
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
            return Ok(());
        }
        status.seen = db
            .prepare("SELECT project,seen FROM chat_sessions WHERE profile=?1 AND identity=?2")?
            .query_map(params![id, status.identity], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(())
    }

    fn cursor(&self, r: &Request) -> Result<Option<String>> {
        let db = self.open()?;
        if !permitted(&db, &r.project, &r.profile, true)? {
            return Err(UNAVAILABLE);
        }
        if r.fresh {
            return Ok(None);
        }
        Ok(db
            .query_row(
                "SELECT session FROM chat_sessions WHERE project=?1 AND profile=?2 AND identity=?3",
                params![r.project, r.profile, r.identity],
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
            "UPDATE workspace SET revision=revision+1 WHERE id=1 AND revision=?1",
            [r.revision],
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
        tx.execute(
            "INSERT INTO turns(project,profile,identity,text,context,answer,state,error,created)
            VALUES(?1,?2,?3,?4,?5,'','stopped','Запрос был прерван.',?6)",
            params![
                r.project,
                r.profile,
                r.identity,
                r.text,
                r.context,
                now() * 1000
            ],
        )?;
        let id = tx.last_insert_rowid();
        if tx.execute(
            "INSERT OR IGNORE INTO operations VALUES(?1,?2)",
            params![r.operation, id],
        )? != 1
        {
            return Err(Failure("Этот запрос уже был отправлен."));
        }
        tx.execute(
            "DELETE FROM chat_sessions WHERE project=?1 AND profile=?2 AND identity=?3",
            params![r.project, r.profile, r.identity],
        )?;
        tx.commit()?;
        Ok(id)
    }

    fn finish(&self, id: i64, outcome: &Result<(String, String)>, partial: &str) -> Result<()> {
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (state, answer, error) = match outcome {
            Ok((answer, session)) => {
                tx.execute("INSERT INTO chat_sessions SELECT project,profile,identity,?1,id FROM turns WHERE id=?2",params![session,id])?;
                ("done", answer.as_str(), "")
            }
            Err(e) => (
                if e.0 == STOP.0 { "stopped" } else { "failed" },
                partial,
                e.0,
            ),
        };
        tx.execute(
            "UPDATE turns SET state=?2,answer=?3,error=?4 WHERE id=?1",
            params![id, state, answer, error],
        )?;
        tx.execute("UPDATE workspace SET revision=revision+1 WHERE id=1", [])?;
        tx.commit()?;
        Ok(())
    }
}

#[tauri::command]
pub async fn inspect_profile(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    profile: String,
) -> Result<Account> {
    let cfg = state.config(&profile)?;
    let mut status = timeout(Duration::from_secs(40), async {
        let version = cfg.version().await?;
        let mut client = Client::connect(&cfg, &[], false, None).await?;
        client.close(false).await;
        client.status.version = version;
        Ok::<_, Failure>(client.status)
    })
    .await
    .map_err(|_| EXPIRED)??;
    state.bind_status(&profile, &mut status)?;
    runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .insert(profile, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn cancel_turn(runtime: State<'_, Runtime>, operation: String) -> Result<()> {
    let mut active = runtime.active.lock().map_err(|_| BUSY)?;
    if active.as_ref().is_some_and(|(id, _)| id == &operation) {
        if let Some((_, tx)) = active.take() {
            let _ = tx.send(());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn send_message(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Request,
    stream: Channel<String>,
) -> Result<()> {
    let _lock = runtime.lock()?;
    let prompt = request.prompt()?;
    let cached = runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .get(&request.profile)
        .cloned()
        .ok_or(STALE)?;
    cached.authorize(&request.identity)?;
    let session = state.cursor(&request)?;
    let cfg = state.config(&request.profile)?;
    let (tx, mut stop) = oneshot::channel();
    *runtime.active.lock().map_err(|_| BUSY)? = Some((request.operation.clone(), tx));
    let result=async {
        let mut client=tokio::select! {
            biased;
            _=&mut stop=>return Err(STOP),
            res=timeout(Duration::from_secs(45),Client::connect(&cfg,&cached.servers,true,session.as_deref()))=>res.map_err(|_|EXPIRED)??,
        };
        client.status.authorize(&request.identity)?;
        let id=state.begin(&request)?;
        let mut partial=String::new();
        let mut delta=|part:&str|{
            partial.push_str(part);
            stream.send(part.to_owned()).map_err(|_|STOP)
        };
        let outcome=tokio::select!{
            biased;
            _=&mut stop=>Err(STOP),
            res=timeout(Duration::from_secs(600),client.chat(&cfg,session.as_deref(),&prompt,&mut delta))=>res.unwrap_or(Err(EXPIRED)),
        };
        client.close(outcome.is_err()).await;
        state.finish(id,&outcome,&partial)?;
        outcome.map(|_|())
    }.await;
    runtime.active.lock().map_err(|_| BUSY)?.take();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        Request {
            project: "first".into(),
            profile: "codex".into(),
            identity: "A".into(),
            operation: uuid::Uuid::new_v4().to_string(),
            revision: 0,
            text: "hello".into(),
            context: "".into(),
            fresh: false,
        }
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
    fn empty_or_oversized_input_is_refused() {
        let mut r = request();
        assert_eq!(r.prompt().unwrap(), "hello");
        r.context = "1".repeat(24001);
        assert!(r.prompt().is_err());
        r.context.clear();
        r.text = " ".into();
        assert!(r.prompt().is_err());
    }
}
