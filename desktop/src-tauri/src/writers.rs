//! A writer owns its paths until the end of the turn, across Pult processes.
//! Only path digests and operation ids go into the coordination database.
use crate::{
    domain::{Failure, Result},
    providers::digest,
    storage::Store,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{fs::File, path::Path, time::Duration};

const BUSY: Failure = Failure("Could not verify the active file writers.");
pub(crate) struct Writer {
    _lease: tempfile::NamedTempFile,
    db_path: std::path::PathBuf,
    name: String,
}

impl Writer {
    pub fn new(store: &Store) -> Result<Self> {
        let lease = tempfile::Builder::new()
            .prefix(".pult-writer-")
            .rand_bytes(24)
            .tempfile_in(store.file.parent().ok_or(BUSY)?)
            .map_err(|_| BUSY)?;
        lease.as_file().try_lock().map_err(|_| BUSY)?;
        let name = lease
            .path()
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(BUSY)?
            .to_owned();
        Ok(Self {
            _lease: lease,
            name,
            db_path: store.file.with_extension("writers"),
        })
    }

    pub fn claim(&self, store: &Store, op: &str, path: &Path) -> Result<Option<String>> {
        let path = path.to_str().ok_or(BUSY)?;
        let key = if cfg!(any(windows, target_os = "macos")) {
            digest(&path.to_lowercase())
        } else {
            digest(path)
        };
        let mut db = Connection::open(store.file.with_extension("writers"))?;
        db.busy_timeout(Duration::from_secs(2))?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS owners(path TEXT PRIMARY KEY, lease TEXT NOT NULL, op TEXT NOT NULL)")?;
        let owner = tx
            .query_row("SELECT lease,op FROM owners WHERE path=?1", [&key], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()?;
        if let Some((name, other)) = owner {
            if name == self.name {
                return Ok(None);
            }
            if !name.starts_with(".pult-writer-")
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            {
                return Err(BUSY);
            }
            match File::options()
                .read(true)
                .write(true)
                .open(store.file.with_file_name(&name))
            {
                Ok(f) => match f.try_lock() {
                    Ok(()) => (),
                    Err(std::fs::TryLockError::WouldBlock) => return Ok(Some(other)),
                    Err(_) => return Err(BUSY),
                },
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(_) => return Err(BUSY),
            }
            tx.execute("DELETE FROM owners WHERE lease=?1", [name])?;
        }
        tx.execute(
            "INSERT INTO owners VALUES(?1,?2,?3)",
            params![key, self.name, op],
        )?;
        tx.commit()?;
        Ok(None)
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        if let Ok(db) =
            Connection::open_with_flags(&self.db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        {
            let _ = db.execute("DELETE FROM owners WHERE lease=?1", [&self.name]);
        }
    }
}

#[test]
fn overlapping_writers_must_wait_and_crashed_leases_are_reclaimed() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("test.sqlite"),
        source: dir.path().join("unused"),
    };
    let one = Writer::new(&store).unwrap();
    let two = Writer::new(&store).unwrap();
    let file = dir.path().join("app.ts");
    assert_eq!(one.claim(&store, "first", &file).unwrap(), None);
    assert_eq!(one.claim(&store, "first", &file).unwrap(), None);
    assert_eq!(
        two.claim(&store, "second", &file).unwrap().as_deref(),
        Some("first")
    );
    assert_eq!(
        two.claim(&store, "second", &dir.path().join("styles.css"))
            .unwrap(),
        None
    );
    drop(one);
    assert_eq!(two.claim(&store, "second", &file).unwrap(), None);
}
