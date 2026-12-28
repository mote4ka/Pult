//! One explicit night request. Same-account resume or an ordered list of distinct recipients.
//! Execution records are device-local and deliberately excluded from backups.
pub(crate) mod pool;
use super::{Request, Store, STALE};
use crate::{
    domain::{Failure, Result},
    providers::{now, Progress},
};
use pool::{Leg, Target};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;
use uuid::Uuid;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const DISABLED: Failure = Failure("Ночной режим отключён. Проверьте настройки.");
const CONTINUE: &str = "Continue the previous unfinished task in this session after a quota reset. First inspect the current project state and the last results. Do not repeat completed actions. Stop and ask if any command outcome is unclear. Keep all original permissions and constraints. Reply in the user's language.";

#[derive(Serialize, Deserialize)]
pub(super) enum Mode {
    Watch {
        #[serde(default)]
        pool: Vec<Target>,
        epoch: String,
        deadline: i64,
    },
    Transfer {
        epoch: String,
        deadline: i64,
        chain: Vec<Leg>,
        remaining: Vec<Target>,
    },
    Resume {
        epoch: String,
        thread: String,
        head: String,
        parent: String,
        deadline: i64,
    },
}

#[derive(Serialize, Deserialize)]
struct Plan {
    request: Request,
    mode: Mode,
    language: String,
    notify: bool,
}

#[derive(Serialize)]
pub(crate) struct View {
    enabled: bool,
    online: bool,
    entries: Vec<Entry>,
}

#[derive(Serialize)]
struct Entry {
    chat: String,
    profile: String,
    operation: String,
    due: i64,
    state: String,
}

pub(super) fn open(store: &Store) -> Result<Connection> {
    let db = Connection::open(store.file.with_extension("night"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS host(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL,epoch TEXT NOT NULL,ping INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS waits(chat TEXT PRIMARY KEY,profile TEXT NOT NULL,operation TEXT UNIQUE NOT NULL,due INTEGER NOT NULL,deadline INTEGER NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL);")?;
    Ok(db)
}

pub(super) fn desired(store: &Store) -> Result<bool> {
    if !store.file.with_extension("night").exists() {
        return Ok(false);
    }
    Ok(open(store)?
        .prepare("SELECT 1 FROM host WHERE version=?1 AND epoch<>''")?
        .exists([VERSION])?)
}

// A new application version must not silently execute an older plan. Revoke
// the previous host as well, even if its process outlived the old desktop.
pub(super) fn on_startup(store: &Store) -> Result<bool> {
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.execute("DELETE FROM host WHERE version<>?1", [VERSION])? > 0 {
        tx.execute("DELETE FROM waits", [])?;
    }
    tx.commit()?;
    desired(store)
}

fn active(db: &Connection, epoch: &str) -> Result<bool> {
    Ok(db
        .prepare("SELECT 1 FROM host WHERE version=?1 AND epoch=?2 AND epoch<>''")?
        .exists(params![VERSION, epoch])?)
}

pub(super) fn watch(store: &Store) -> Result<Mode> {
    let db = open(store)?;
    let epoch = db
        .query_row(
            "SELECT epoch FROM host WHERE version=?1 AND epoch<>'' AND ping BETWEEN ?2 AND ?3",
            params![VERSION, now() - 30, now() + 5],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(DISABLED)?;
    Ok(Mode::Watch {
        pool: vec![],
        epoch,
        deadline: now() + 12 * 3600,
    })
}

fn setup(store: &Store, enable: bool) -> Result<()> {
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !enable
        || !tx
            .prepare("SELECT 1 FROM host WHERE version=?1 AND epoch<>''")?
            .exists([VERSION])?
    {
        tx.execute("DELETE FROM waits", [])?;
        let epoch = if enable {
            Uuid::new_v4().to_string()
        } else {
            String::new()
        };
        tx.execute(
            "INSERT OR REPLACE INTO host VALUES(1,?1,?2,0)",
            params![VERSION, epoch],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn before_restore(store: &Store) -> Result<()> {
    if store.file.with_extension("night").exists() {
        setup(store, false)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn night_status(
    state: State<'_, Store>,
    enable: Option<bool>,
    cancel: Option<String>,
) -> Result<View> {
    crate::worker(state, move |store| {
        if let Some(value) = enable {
            let _activity = store.activity(false)?;
            setup(&store, value)?;
            if value {
                if let Err(error) = super::service::start(&store) {
                    // Preserve existing waits when a restart fails. The UI
                    // can still show them and let the user cancel or retry.
                    if !open(&store)?.prepare("SELECT 1 FROM waits")?.exists([])? {
                        setup(&store, false)?;
                    }
                    return Err(error);
                }
            }
        }
        if !store.file.with_extension("night").exists() {
            return Ok(View {
                enabled: false,
                online: false,
                entries: vec![],
            });
        }
        let db = open(&store)?;
        if let Some(op) = cancel {
            if db.execute("DELETE FROM waits WHERE operation=?1", [op])? != 1 {
                return Err(STALE);
            }
        }
        let ping: Option<i64> = db
            .query_row(
                "SELECT ping FROM host WHERE version=?1 AND epoch<>''",
                [VERSION],
                |r| r.get(0),
            )
            .optional()?;
        let entries = db
            .prepare(
                "SELECT chat,profile,operation,due,state FROM waits WHERE EXISTS
                (SELECT 1 FROM host WHERE version=?1 AND epoch<>'') ORDER BY due",
            )?
            .query_map([VERSION], |r| {
                Ok(Entry {
                    chat: r.get(0)?,
                    profile: r.get(1)?,
                    operation: r.get(2)?,
                    due: r.get(3)?,
                    state: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let online = ping.is_some_and(|p| (now() - 30..=now() + 5).contains(&p));
        if enable.is_none() && ping.is_some() && !online {
            super::service::recover(&store);
        }
        Ok(View {
            enabled: ping.is_some(),
            online,
            entries,
        })
    })
    .await
}

// Never put user text, attachments, one-time grants or environment data in the schedule.
pub(super) fn defer(
    store: &Store,
    r: &Request,
    progress: &Progress,
    mode: &Mode,
    notify: bool,
) -> Result<()> {
    if matches!(mode, Mode::Transfer { .. })
        || matches!(mode, Mode::Watch{pool,..} if !pool.is_empty())
    {
        return pool::handoff(store, r, progress, mode, notify);
    }
    let Mode::Watch {
        epoch, deadline, ..
    } = mode
    else {
        return Err(STALE);
    };
    let (thread, head, reset) = progress.exhausted.as_ref().ok_or(STALE)?;
    let due = reset.checked_add(5).ok_or(STALE)?;
    if due > *deadline {
        return Ok(());
    }
    if due <= now() || head.is_empty() || Uuid::parse_str(thread).is_err() {
        return Err(STALE);
    }
    let main = store.open()?;
    let revision = main.query_row(
        "SELECT c.modified FROM chats c JOIN turns t ON t.chat=c.id
         JOIN operations o ON o.turn_id=t.id JOIN projects p ON p.id=t.project
         WHERE o.id=?1 AND c.id=?2 AND c.archived=0 AND p.policy<=?3 AND t.state='failed'
         AND t.id=(SELECT max(id) FROM turns WHERE chat=c.id)",
        params![r.operation, r.chat, r.revision],
        |row| row.get(0),
    )?;
    let request = Request {
        personal: false,
        helper: None,
        operation: Uuid::new_v4().to_string(),
        project: r.project.clone(),
        profile: r.profile.clone(),
        identity: r.identity.clone(),
        version: r.version.clone(),
        chat: r.chat.clone(),
        revision,
        generation: r.generation.clone(),
        subagents: r.subagents,
        max_subagents: r.max_subagents,
        text: CONTINUE.into(),
        context: String::new(),
        fresh: false,
        approval: None,
        attachments: vec![],
        review: None,
    };
    enqueue(
        store,
        request,
        Mode::Resume {
            epoch: epoch.clone(),
            deadline: *deadline,
            thread: thread.clone(),
            head: head.clone(),
            parent: r.operation.clone(),
        },
        notify,
        due,
    )
}

fn enqueue(store: &Store, request: Request, mode: Mode, notify: bool, due: i64) -> Result<()> {
    let (epoch, deadline) = match &mode {
        Mode::Resume {
            epoch, deadline, ..
        }
        | Mode::Transfer {
            epoch, deadline, ..
        } => (epoch.clone(), *deadline),
        _ => return Err(STALE),
    };
    let plan = Plan {
        request,
        mode,
        language: crate::language::label("en", "ru", "zh-CN").into(),
        notify,
    };
    let payload = serde_json::to_string(&plan).map_err(|_| STALE)?;
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !active(&tx, &epoch)? {
        return Err(DISABLED);
    }
    tx.execute(
        "INSERT OR REPLACE INTO waits VALUES(?1,?2,?3,?4,?5,'waiting',?6)",
        params![
            plan.request.chat,
            plan.request.profile,
            plan.request.operation,
            due,
            deadline,
            payload
        ],
    )?;
    tx.commit()?;
    Ok(())
}

// The worker owns both chat and profile locks. A second worker, a revoked
// schedule, a new message or a changed account must never authorize this send.
pub(super) fn validate(store: &Store, r: &Request, mode: &Mode, consume: bool) -> Result<()> {
    let (epoch, deadline, parent, source, identity, transfer) = match mode {
        Mode::Resume {
            epoch,
            deadline,
            parent,
            ..
        } => (epoch, deadline, parent, &r.profile, &r.identity, false),
        Mode::Transfer {
            epoch,
            deadline,
            chain,
            remaining,
        } => {
            let from = chain.last().ok_or(STALE)?;
            pool::check_chain(&store.open()?, r, chain, remaining)?;
            (
                epoch,
                deadline,
                &from.operation,
                &from.profile,
                &from.identity,
                true,
            )
        }
        Mode::Watch { .. } => return Err(STALE),
    };
    if now() > *deadline
        || r.approval.is_some()
        || r.review.is_some()
        || r.text != if transfer { pool::CONTINUE } else { CONTINUE }
        || r.fresh != transfer
        || r.personal
        || r.helper.is_some()
        || !r.context.is_empty()
        || !r.attachments.is_empty()
    {
        return Err(STALE);
    }
    let main = store.open()?;
    store.check_chat(&main, r)?;
    if !main
        .prepare(
            "SELECT 1 FROM chats c JOIN projects p ON c.project=p.id JOIN turns t ON t.chat=c.id
           JOIN operations o ON o.turn_id=t.id JOIN profile_logins l ON l.profile=t.profile
           WHERE c.id=?1 AND c.modified=?2 AND c.archived=0 AND p.policy<=?2 AND c.task_revision<=?2 AND o.id=?3
           AND t.profile=?4 AND t.identity=?5 AND l.identity=?5 AND t.state='failed'
           AND t.id=(SELECT max(id) FROM turns WHERE chat=c.id)",
        )?
        .exists(params![r.chat, r.revision, parent, source, identity])?
    {
        return Err(STALE);
    }
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !active(&tx, epoch)?
        || !tx
            .prepare(
                "SELECT 1 FROM waits WHERE operation=?1 AND chat=?2 AND profile=?3
          AND state='claimed' AND due<=?4 AND deadline=?5 AND deadline>=?4",
            )?
            .exists(params![r.operation, r.chat, r.profile, now(), deadline])?
    {
        return Err(STALE);
    }
    if consume {
        tx.execute("DELETE FROM waits WHERE operation=?1", [&r.operation])?;
    }
    tx.commit()?;
    Ok(())
}

fn claim(store: &Store) -> Result<Option<Plan>> {
    let mut db = open(store)?;
    // The dispatcher is the sole claimant. On its next tick a claimed item
    // must belong to a live background worker. Never replay an orphan.
    let claimed = db
        .prepare("SELECT operation FROM waits WHERE state='claimed'")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let jobs = super::queue::list(store)?;
    if !claimed.is_empty() {
        for op in claimed {
            if !jobs.iter().any(|job| job.operation == op) {
                pause(store, &op)?;
            }
        }
    }
    // Do not race the previous worker's chat lock during a handoff.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let at = now();
    if tx.execute(
        "UPDATE host SET ping=?1 WHERE version=?2 AND epoch<>''",
        params![at, VERSION],
    )? != 1
    {
        return Ok(None);
    }
    tx.execute(
        "UPDATE waits SET state='paused',payload='' WHERE state<>'paused' AND deadline<?1",
        [at],
    )?;
    let row: Option<(String, String, String, String)> = tx.query_row(
        "SELECT operation,chat,profile,payload FROM waits WHERE state='waiting' AND due<=?1 ORDER BY due LIMIT 1",
        [at], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).optional()?;
    let mut plan = None;
    if let Some((op, chat, profile, payload)) = row {
        if jobs.iter().any(|task| task.chat == chat) {
            tx.execute(
                "UPDATE waits SET due=?1 WHERE operation=?2",
                params![at + 3, op],
            )?;
            tx.commit()?;
            return Ok(None);
        }
        plan = serde_json::from_str::<Plan>(&payload).ok().filter(|p| {
            matches!(p.mode, Mode::Resume { .. } | Mode::Transfer { .. })
                && p.request.operation == op
                && p.request.profile == profile
                && p.request.chat == chat
        });
        let state = if plan.is_some() { "claimed" } else { "paused" };
        tx.execute(
            "UPDATE waits SET state=?2,payload='' WHERE operation=?1 AND state='waiting'",
            params![op, state],
        )?;
    }
    tx.commit()?;
    Ok(plan)
}

pub(super) fn pause(store: &Store, operation: &str) -> Result<()> {
    open(store)?.execute(
        "UPDATE waits SET state='paused',payload='' WHERE operation=?1 AND state='claimed'",
        [operation],
    )?;
    Ok(())
}

pub(super) async fn tick(store: &Store) -> Result<()> {
    let _activity = store.activity(false)?;
    if let Some(plan) = claim(store)? {
        let op = plan.request.operation.clone();
        if validate(store, &plan.request, &plan.mode, false).is_err()
            || super::background::submit_continuation(
                store,
                plan.request,
                plan.mode,
                plan.language,
                plan.notify,
            )
            .await
            .is_err()
        {
            pause(store, &op)?;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::super::tests::request;
    use super::*;

    fn pending() -> (tempfile::TempDir, Store, Mode) {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("legacy.sqlite"),
        };
        setup(&db, true).unwrap();
        assert!(watch(&db).is_err());
        assert!(claim(&db).unwrap().is_none());
        let mode = watch(&db).unwrap();
        let mut r = request();
        r.text = "user-private-text".into();
        r.subagents = true;
        r.max_subagents = Some(3);
        let id = db.begin(&r).unwrap();
        db.finish(id, &Err(Failure("quota")), "partial").unwrap();
        let progress = Progress {
            exhausted: Some((Uuid::new_v4().to_string(), "head".into(), now() + 120)),
            ..Default::default()
        };
        defer(&db, &r, &progress, &mode, false).unwrap();
        assert!(claim(&db).unwrap().is_none());
        let schedule = open(&db).unwrap();
        let payload: String = schedule
            .query_row("SELECT payload FROM waits", [], |row| row.get(0))
            .unwrap();
        assert!(!payload.contains("user-private-text"));
        schedule.execute("UPDATE waits SET due=0", []).unwrap();
        (dir, db, mode)
    }

    #[test]
    fn only_a_single_worker_can_consume_the_continuation() {
        let (_dir, db, _) = pending();
        let plan = claim(&db).unwrap().unwrap();
        assert_eq!(plan.request.max_subagents, Some(3));
        assert!(plan.request.subagents);
        assert!(plan.request.context.is_empty());
        assert!(plan.request.attachments.is_empty());
        assert!(plan.request.approval.is_none());
        let ticket = super::super::queue::Ticket::join(&db, &plan.request).unwrap();
        assert!(claim(&db).unwrap().is_none());
        validate(&db, &plan.request, &plan.mode, false).unwrap();
        validate(&db, &plan.request, &plan.mode, true).unwrap();
        assert!(validate(&db, &plan.request, &plan.mode, true).is_err());
        db.begin(&plan.request).unwrap();
        drop(ticket);
        assert!(claim(&db).unwrap().is_none());
    }

    #[test]
    fn cancellation_restore_or_a_stale_chat_block_dispatch() {
        for change in ["cancel", "restore", "identity", "chat", "policy", "expired"] {
            let (_dir, db, _) = pending();
            let plan = claim(&db).unwrap().unwrap();
            match change {
                "cancel" => {
                    open(&db).unwrap().execute("DELETE FROM waits", []).unwrap();
                }
                "restore" => {
                    before_restore(&db).unwrap();
                    setup(&db, true).unwrap();
                }
                "identity" => {
                    db.open()
                        .unwrap()
                        .execute("UPDATE profile_logins SET identity='B'", [])
                        .unwrap();
                }
                "chat" => {
                    db.open()
                        .unwrap()
                        .execute("UPDATE chats SET modified=modified+1", [])
                        .unwrap();
                }
                "policy" => {
                    db.open()
                        .unwrap()
                        .execute("UPDATE projects SET policy=99", [])
                        .unwrap();
                }
                "expired" => {
                    open(&db)
                        .unwrap()
                        .execute("UPDATE waits SET deadline=0", [])
                        .unwrap();
                }
                _ => unreachable!(),
            }
            assert!(
                validate(&db, &plan.request, &plan.mode, true).is_err(),
                "{change}"
            );
        }
    }

    #[test]
    fn version_change_revokes_the_previous_dispatcher() {
        let (_dir, db, _) = pending();
        assert!(on_startup(&db).unwrap());
        open(&db)
            .unwrap()
            .execute("UPDATE host SET version='old'", [])
            .unwrap();
        assert!(!on_startup(&db).unwrap());
        assert!(!open(&db)
            .unwrap()
            .prepare("SELECT 1 FROM waits")
            .unwrap()
            .exists([])
            .unwrap());
    }

    #[test]
    fn malformed_and_orphaned_waits_are_paused_and_never_replayed() {
        let (_dir, db, _) = pending();
        let schedule = open(&db).unwrap();
        schedule
            .execute(
                "INSERT INTO waits VALUES('other','codex','bad',-1,?1,'waiting','bad')",
                [now() + 10],
            )
            .unwrap();
        assert!(claim(&db).unwrap().is_none());
        let p = claim(&db).unwrap().unwrap();
        assert!(claim(&db).unwrap().is_none());
        assert!(validate(&db, &p.request, &p.mode, true).is_err());
        assert_eq!(
            schedule
                .query_row(
                    "SELECT COUNT(*) FROM waits WHERE state='paused' AND payload=''",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
    }
}
