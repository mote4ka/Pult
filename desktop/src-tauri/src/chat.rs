use crate::{
    domain::{Failure, Result, Snapshot},
    providers::{Account, Client, Config, Generation},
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
const VERSION: Failure =
    Failure("Версия Codex CLI изменилась. Обновите список и проверьте получателя.");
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
    chat: String,
    generation: Generation,
    project: String,
    profile: String,
    identity: String,
    version: String,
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
            .prepare("SELECT chat,seen FROM chat_sessions WHERE profile=?1 AND identity=?2")?
            .query_map(params![id, status.identity], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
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
        if !permitted(&db, &r.project, &r.profile, true)? {
            return Err(UNAVAILABLE);
        }
        self.check_chat(&db, r)?;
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
        self.check_chat(&tx, r)?;
        let title = r.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let created = crate::storage::now_millis();
        tx.execute(
            "UPDATE chats SET updated=?2, title=CASE WHEN title='' THEN substr(?3,1,60) ELSE title END,
             model=?4,effort=?5 WHERE id=?1",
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

    fn finish(&self, id: i64, outcome: &Result<(String, String)>, partial: &str) -> Result<()> {
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (state, answer, error) = match outcome {
            Ok((answer, session)) => {
                tx.execute("INSERT INTO chat_sessions SELECT chat,profile,identity,?1,id FROM turns WHERE id=?2",params![session,id])?;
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    project: String,
    profile: String,
    identity: String,
    version: String,
    revision: i64,
    remember: bool,
}

impl Store {
    fn check_selection(&self, db: &rusqlite::Connection, choice: &Selection) -> Result<()> {
        if !permitted(db, &choice.project, &choice.profile, true)? {
            return Err(UNAVAILABLE);
        }
        let current: i64 =
            db.query_row("SELECT revision FROM workspace WHERE id=1", [], |row| {
                row.get(0)
            })?;
        if choice.revision != current {
            return Err(STALE);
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
            tx.execute("UPDATE workspace SET revision=revision+1 WHERE id=1", [])?;
        }
        let snapshot = self.snapshot(&tx)?;
        tx.commit()?;
        Ok(snapshot)
    }
}

// Switching only probes the target. No prompt or session from the old profile crosses this boundary.
#[tauri::command]
pub async fn choose_profile(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    choice: Selection,
) -> Result<(Snapshot, Account)> {
    let _lock = runtime.lock()?;
    state.check_selection(&state.open()?, &choice)?;
    let status = inspect_profile(state.clone(), runtime.clone(), choice.profile.clone()).await?;
    let snapshot = state.select_verified(&choice, &status)?;
    Ok((snapshot, status))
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
    request.generation.check(&cached)?;
    if cached.version != request.version {
        return Err(VERSION);
    }
    let session = state.cursor(&request)?;
    let cfg = state.config(&request.profile)?;
    let (tx, mut stop) = oneshot::channel();
    *runtime.active.lock().map_err(|_| BUSY)? = Some((request.operation.clone(), tx));
    let result=async {
        let mut client=tokio::select! {
            biased;
            _=&mut stop=>return Err(STOP),
            res=timeout(Duration::from_secs(45),async {
                if cfg.version().await?!=request.version {return Err(VERSION)}
                Client::connect(&cfg,&cached.servers,true,session.as_deref()).await
            })=>res.map_err(|_|EXPIRED)??,
        };
        client.status.authorize(&request.identity)?;
        request.generation.check(&client.status)?;
        let id=state.begin(&request)?;
        let mut partial=String::new();
        let mut delta=|part:&str|{
            partial.push_str(part);
            stream.send(part.to_owned()).map_err(|_|STOP)
        };
        let outcome=tokio::select!{
            biased;
            _=&mut stop=>Err(STOP),
            res=timeout(Duration::from_secs(600),client.chat(&cfg,session.as_deref(),&prompt,&request.generation,&mut delta))=>res.unwrap_or(Err(EXPIRED)),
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
            chat: "first".into(),
            generation: Generation {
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
            context: "".into(),
            fresh: false,
        }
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
        let mut status = Account {
            identity: "A".into(),
            ..Default::default()
        };
        db.bind_status("codex", &mut status).unwrap();
        assert_eq!(status.seen["first"], 1);
        assert_eq!(status.seen[&b_id], id);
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
            assert_eq!(active.seen["first"], seen);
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
