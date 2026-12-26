//! Cross-process admission. Only scheduling metadata lives here, never a request
//! or an instruction to start one. A dead worker cannot cause a retry.
use super::{Request, Store, BUSY, LOGIN_BUSY, STOP};
use crate::domain::{Failure, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::{fs::File, path::PathBuf, time::Duration};
use tauri::State;

const LIMIT: i64 = 2;
fn limit(db: &Connection) -> Result<i64> {
    Ok(db
        .query_row("SELECT capacity FROM preferences WHERE id=1", [], |row| {
            row.get(0)
        })
        .optional()?
        .unwrap_or(LIMIT))
}

#[tauri::command]
pub(crate) async fn agent_capacity(state: State<'_, Store>, capacity: Option<i64>) -> Result<i64> {
    crate::worker(state, move |store| {
        let db = open(&store)?;
        if let Some(n) = capacity {
            if !(1..=4).contains(&n) {
                return Err(CLOSED);
            }
            db.execute(
                "INSERT OR REPLACE INTO preferences(id,capacity) VALUES(1,?1)",
                [n],
            )?;
        }
        limit(&db)
    })
    .await
}

pub(super) fn endpoint(store: &Store, operation: &str) -> Result<(String, String, String)> {
    open(store)?
        .query_row(
            "SELECT chat,profile,lease FROM jobs WHERE operation=?1",
            [operation],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| CLOSED)
}
const QUEUE_LIMIT: i64 = 12;
const CLOSED: Failure = Failure("Фоновая задача уже недоступна.");

fn lock(store: &Store, group: &str, id: &str, exclusive: bool) -> Result<File> {
    let name = format!("{group}-{}.lock", crate::providers::digest(id));
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(store.file.with_extension(name))
        .map_err(|_| BUSY)?;
    if exclusive {
        file.try_lock()
    } else {
        file.try_lock_shared()
    }
    .map_err(|_| BUSY)?;
    Ok(file)
}

pub(super) fn profile_guard(store: &Store, id: &str, login: bool) -> Result<File> {
    lock(store, "profile", id, login).map_err(|_| LOGIN_BUSY)
}

pub(crate) fn chat_guard(store: &Store, id: &str) -> Result<File> {
    lock(store, "chat", id, true)
}

#[derive(Serialize, Debug)]
pub(crate) struct Task {
    pub(super) operation: String,
    pub(super) chat: String,
    pub(super) profile: String,
    pub(super) project: String,
    pub(super) running: bool,
    pub(super) cancelled: bool,
    pub(super) started: i64,
    pub(super) turn: Option<i64>,
}

fn path(store: &Store) -> PathBuf {
    store.file.with_extension("agents")
}

fn open(store: &Store) -> Result<Connection> {
    let db = Connection::open(path(store))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF;
         CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1),capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 4));
         CREATE TABLE IF NOT EXISTS jobs(
           seq INTEGER PRIMARY KEY, operation TEXT NOT NULL UNIQUE,
           chat TEXT NOT NULL UNIQUE, profile TEXT NOT NULL, project TEXT NOT NULL,
           running INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0,
           started INTEGER NOT NULL, lease TEXT NOT NULL
         );",
    )?;
    Ok(db)
}

// The OS releases locks even on a crash. Never infer liveness from a PID
// or a clock (long sleeps and clock changes are common on laptops).
fn reap(db: &Connection, store: &Store) -> Result<()> {
    let mut q = db.prepare("SELECT operation,lease FROM jobs")?;
    let rows = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (op, name) in rows {
        if !name.starts_with(".pult-job-")
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
        {
            return Err(CLOSED);
        }
        let stale = match File::options()
            .read(true)
            .write(true)
            .open(store.file.with_file_name(name))
        {
            Ok(f) => f.try_lock().is_ok(),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        };
        if stale {
            db.execute("DELETE FROM jobs WHERE operation=?1", [op])?;
        }
    }
    Ok(())
}

pub(super) struct Ticket {
    db: Connection,
    _lease: tempfile::NamedTempFile,
    operation: String,
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let _ = self
            .db
            .execute("DELETE FROM jobs WHERE operation=?1", [&self.operation]);
    }
}

impl Ticket {
    pub(super) fn join(store: &Store, request: &Request) -> Result<Self> {
        let lease = tempfile::Builder::new()
            .prefix(".pult-job-")
            .rand_bytes(24)
            .tempfile_in(store.file.parent().ok_or(CLOSED)?)
            .map_err(|_| CLOSED)?;
        lease.as_file().try_lock().map_err(|_| CLOSED)?;
        let name = lease
            .path()
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(CLOSED)?;
        let mut db = open(store)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        reap(&tx, store)?;
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM jobs", [], |r| r.get(0))?;
        if count >= QUEUE_LIMIT {
            return Err(Failure("Очередь фоновых задач заполнена."));
        }
        tx.execute(
            "INSERT INTO jobs(operation,chat,profile,project,started,lease)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                request.operation,
                request.chat,
                request.profile,
                request.project,
                crate::storage::now_millis(),
                name
            ],
        )?;
        tx.commit()?;
        Ok(Self {
            db,
            _lease: lease,
            operation: request.operation.clone(),
        })
    }

    pub(super) fn cancelled(&self) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT cancelled FROM jobs WHERE operation=?1",
            [&self.operation],
            |r| r.get(0),
        )?)
    }

    pub(super) fn admit(&mut self, store: &Store) -> Result<bool> {
        if self.cancelled()? {
            return Err(STOP);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        reap(&tx, store)?;
        let admitted = tx.execute(
            "UPDATE jobs SET running=1 WHERE operation=?1 AND cancelled=0 AND
               (SELECT COUNT(*) FROM jobs WHERE running=1) < ?2 AND
               seq=(SELECT MIN(seq) FROM jobs WHERE running=0 AND cancelled=0)",
            params![self.operation, limit(&tx)?],
        )?;
        tx.commit()?;
        Ok(admitted == 1)
    }
}

pub(super) fn list(store: &Store) -> Result<Vec<Task>> {
    if !path(store).exists() {
        return Ok(vec![]);
    }
    let mut db = open(store)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    reap(&tx, store)?;
    let mut rows = tx.prepare("SELECT operation,chat,profile,project,running,cancelled,started FROM jobs ORDER BY seq")?
        .query_map([], |r| Ok(Task {
            operation: r.get(0)?, chat: r.get(1)?, profile: r.get(2)?, project: r.get(3)?,
            running: r.get(4)?, cancelled: r.get(5)?, started: r.get(6)?, turn: None,
        }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    tx.commit()?;
    if !rows.is_empty() && store.file.exists() {
        let history =
            Connection::open_with_flags(&store.file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut lookup = history.prepare("SELECT turn_id FROM operations WHERE id=?1")?;
        for task in &mut rows {
            task.turn = lookup
                .query_row([&task.operation], |row| row.get(0))
                .optional()?;
        }
    }
    Ok(rows)
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Observed {
    Tasks(Vec<Task>),
    Changed { tasks: Vec<Task>, revision: i64 },
}
#[tauri::command]
pub(crate) async fn agent_tasks(
    state: State<'_, Store>,
    revision: Option<i64>,
) -> Result<Observed> {
    crate::worker(state, move |db| {
        let tasks = list(&db)?;
        // A short Telegram turn or a model change can fall entirely between polls.
        if let Some(previous) = revision.filter(|_| {
            db.file.with_extension("telegram").exists() || db.file.with_extension("night").exists()
        }) {
            let workspace =
                Connection::open_with_flags(&db.file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let revision: i64 =
                workspace.query_row("SELECT revision FROM workspace WHERE id=1", [], |row| {
                    row.get(0)
                })?;
            if revision > previous {
                return Ok(Observed::Changed { tasks, revision });
            }
        }
        Ok(Observed::Tasks(tasks))
    })
    .await
}

pub(super) fn cancel(store: &Store, operation: &str) -> Result<()> {
    if open(store)?.execute(
        "UPDATE jobs SET cancelled=1 WHERE operation=?1",
        [operation],
    )? == 1
    {
        Ok(())
    } else {
        Err(CLOSED)
    }
}

#[tauri::command]
pub(crate) async fn cancel_agent(state: State<'_, Store>, operation: String) -> Result<()> {
    crate::worker(state, move |db| cancel(&db, &operation)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("legacy.sqlite"),
        };
        (dir, db)
    }

    #[test]
    fn admission_is_fifo_and_crashes_release_slots_without_replay() {
        let (_dir, store) = fixture();
        let join = |id: &str| {
            let mut r = super::super::tests::request();
            r.chat = id.into();
            r.operation = uuid::Uuid::new_v4().to_string();
            Ticket::join(&store, &r).unwrap()
        };
        let mut a = join("a");
        let mut b = join("b");
        let mut c = join("c");
        let d = join("d");
        assert!(!b.admit(&store).unwrap());
        assert!(a.admit(&store).unwrap());
        assert!(b.admit(&store).unwrap());
        assert!(!c.admit(&store).unwrap());
        assert_eq!(list(&store).unwrap().len(), 4);
        cancel(&store, &d.operation).unwrap();
        assert!(d.cancelled().unwrap());
        a._lease.as_file().unlock().unwrap();
        assert!(c.admit(&store).unwrap());
        assert_eq!(list(&store).unwrap().len(), 3);
        drop((a, b, c, d));
        assert!(list(&store).unwrap().is_empty());
    }

    #[test]
    fn lowering_capacity_only_affects_admission() {
        let (_dir, store) = fixture();
        let db = open(&store).unwrap();
        assert_eq!(limit(&db).unwrap(), 2);
        db.execute("INSERT INTO preferences VALUES(1,1)", [])
            .unwrap();
        let mut r = super::super::tests::request();
        let mut first = Ticket::join(&store, &r).unwrap();
        assert!(first.admit(&store).unwrap());
        r.operation = uuid::Uuid::new_v4().to_string();
        r.chat = "second".into();
        let mut other = Ticket::join(&store, &r).unwrap();
        assert!(!other.admit(&store).unwrap());
        db.execute("UPDATE preferences SET capacity=3", []).unwrap();
        assert!(other.admit(&store).unwrap());
        assert!(db.execute("UPDATE preferences SET capacity=5", []).is_err());
    }

    #[test]
    fn reopening_tracks_the_saved_turn_and_never_resubmits_a_job() {
        let (_dir, store) = fixture();
        let r = super::super::tests::request();
        let history = store.open().unwrap();
        let ticket = Ticket::join(&store, &r).unwrap();
        assert_eq!(list(&store).unwrap()[0].turn, None);
        let id = store.begin(&r).unwrap();
        assert_eq!(list(&store).unwrap()[0].turn, Some(id));
        assert!(Ticket::join(&store, &r).is_err());
        drop(ticket);
        assert!(list(&store).unwrap().is_empty());
        let count: i64 = history
            .query_row("SELECT COUNT(*) FROM turns", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn another_process_cannot_reuse_a_chat_or_change_an_active_login() {
        let (_dir, store) = fixture();
        let guard = chat_guard(&store, "one").unwrap();
        assert!(chat_guard(&store, "one").is_err());
        assert!(chat_guard(&store, "two").is_ok());
        let profile = profile_guard(&store, "a", false).unwrap();
        assert!(profile_guard(&store, "a", false).is_ok());
        assert!(profile_guard(&store, "a", true).is_err());
        drop((guard, profile));
        assert!(profile_guard(&store, "a", true).is_ok());
    }
}
