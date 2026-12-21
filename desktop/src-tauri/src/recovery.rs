//! Local workspace snapshots. Paths and table names never come from the webview.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, TransactionBehavior,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const BUSY: Failure = Failure("Дождитесь окончания запросов и входа во всех окнах.");
const ACCESS: Failure =
    Failure("Не удалось открыть хранилище копий. Проверьте права и свободное место.");
const INVALID: Failure = Failure("Копия повреждена или несовместима с этой версией Pult.");
// Optional extension used by the agents builds since schema 5. Keep the
// declaration identical for the sqlite_schema comparison during restore.
const DOCUMENTS: &str = "CREATE TABLE IF NOT EXISTS local_documents (
            project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            section TEXT NOT NULL CHECK(section IN ('chat','agents')),
            version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project, section))";
const TABLES: &[&str] = &[
    "workspace",
    "profiles",
    "projects",
    "access",
    "chats",
    "turns",
    "context_blocks",
    "profile_logins",
    "archived_sessions",
    "operations",
    "chat_folders",
    "chat_locations",
    "turn_details",
    "turn_attachments",
];

#[derive(Serialize)]
pub(crate) struct CopyInfo {
    pub id: String,
    pub created: u64,
    pub bytes: u64,
}

fn checksum(path: &Path) -> Result<String> {
    let mut sha = Sha256::new();
    use std::{fmt::Write, io::Read};
    let mut input = File::open(path).map_err(|_| ACCESS)?;
    let mut buf = [0; 16384];
    loop {
        let n = input.read(&mut buf).map_err(|_| ACCESS)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    let mut hash = String::with_capacity(64);
    for b in sha.finalize() {
        write!(&mut hash, "{b:02x}").unwrap();
    }
    Ok(hash)
}

fn valid_id(id: &str) -> bool {
    id.len() == 97
        && id.as_bytes()[32] == b'-'
        && id
            .bytes()
            .enumerate()
            .all(|(i, b)| i == 32 || b.is_ascii_hexdigit())
}

fn verify(db: &Connection, schema: &str) -> Result<()> {
    let check: String = db.query_row(&format!("PRAGMA {schema}.integrity_check"), [], |r| {
        r.get(0)
    })?;
    let version: i64 = db.query_row(&format!("PRAGMA {schema}.user_version"), [], |r| r.get(0))?;
    if version != 7
        || check != "ok"
        || db
            .prepare(&format!("PRAGMA {schema}.foreign_key_check"))?
            .exists([])?
    {
        return Err(INVALID);
    }
    Ok(())
}

impl Store {
    // Shared across Pult processes, automatically released on crash.
    pub(crate) fn activity(&self, exclusive: bool) -> Result<File> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.file.with_extension("activity"))
            .map_err(|_| ACCESS)?;
        if exclusive {
            lock.try_lock()
        } else {
            lock.try_lock_shared()
        }
        .map_err(|_| BUSY)?;
        Ok(lock)
    }

    fn copies_dir(&self) -> Result<PathBuf> {
        let path = self.file.with_file_name("backups");
        if !path.exists() {
            let mut dir = fs::DirBuilder::new();
            dir.recursive(false);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                dir.mode(0o700);
            }
            if let Err(e) = dir.create(&path) {
                if e.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(ACCESS);
                }
            }
        }
        if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(ACCESS);
        }
        Ok(path)
    }

    pub(crate) fn copies(&self) -> Result<Vec<CopyInfo>> {
        let mut copies = Vec::new();
        for entry in fs::read_dir(self.copies_dir()?).map_err(|_| ACCESS)? {
            let entry = entry.map_err(|_| ACCESS)?;
            let name = entry.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|n| n.strip_suffix(".sqlite"))
                .filter(|id| valid_id(id))
            else {
                continue;
            };
            let meta = entry.metadata().map_err(|_| ACCESS)?;
            if !meta.is_file() {
                continue;
            }
            let created = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |time| time.as_millis() as u64);
            copies.push(CopyInfo {
                id: id.into(),
                created,
                bytes: meta.len(),
            });
        }
        copies.sort_by_key(|c| std::cmp::Reverse(c.created));
        Ok(copies)
    }

    fn write_copy(&self, source: &Connection) -> Result<()> {
        let dir = self.copies_dir()?;
        let key = Uuid::new_v4().simple();
        let temp = dir.join(format!("{key}.tmp"));
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| ACCESS)?;
        let result = (|| {
            let mut copy = Connection::open(&temp)?;
            copy.execute_batch("PRAGMA trusted_schema=OFF;")?;
            if Backup::new(source, &mut copy)?.step(-1)? != StepResult::Done {
                return Err(BUSY);
            }
            // Make the copy self-contained even when the source runs in WAL mode.
            let journal: String = copy.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
            if journal != "delete" {
                return Err(INVALID);
            }
            verify(&copy, "main")?;
            copy.close().map_err(|_| ACCESS)?;
            let hash = checksum(&temp)?;
            fs::rename(&temp, dir.join(format!("{key}-{hash}.sqlite"))).map_err(|_| ACCESS)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }

    pub(crate) fn backup_for_update(&self) -> Result<File> {
        let idle = self.activity(true)?;
        self.write_copy(&self.open()?)?;
        Ok(idle)
    }

    pub(crate) fn backup(&self) -> Result<Vec<CopyInfo>> {
        let _idle = self.backup_for_update()?;
        self.copies()
    }

    pub(crate) fn restore(&self, id: &str, revision: i64) -> Result<()> {
        if !valid_id(id) {
            return Err(INVALID);
        }
        let _idle = self.activity(true)?;
        let path = self.copies_dir()?.join(format!("{id}.sqlite"));
        if !path.symlink_metadata().is_ok_and(|m| m.is_file()) || checksum(&path)? != id[33..] {
            return Err(INVALID);
        }
        // Copy into a private schema, never execute a backup's schema on the live database.
        let archive = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        archive.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
        let mut db = self.open()?;
        db.execute_batch("ATTACH DATABASE ':memory:' AS saved")?;
        if Backup::new_with_names(&archive, "main", &mut db, "saved")?.step(-1)? != StepResult::Done
        {
            return Err(BUSY);
        }
        if db.query_row("PRAGMA saved.user_version", [], |row| row.get::<_, i64>(0))? == 5 {
            // Upgrade only the in-memory copy, leaving the original backup intact.
            db.execute_batch(
                &include_str!("../migrations/006_folders.sql")
                    .replace("CREATE TABLE ", "CREATE TABLE saved.")
                    .replace("PRAGMA user_version", "PRAGMA saved.user_version"),
            )?;
        }
        if db.query_row("PRAGMA saved.user_version", [], |row| row.get::<_, i64>(0))? == 6 {
            db.execute_batch(
                &include_str!("../migrations/007_attachments.sql")
                    .replace("CREATE TABLE ", "CREATE TABLE saved.")
                    .replace("PRAGMA user_version", "PRAGMA saved.user_version"),
            )?;
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Deleting projects cascades into local_documents. Include it in the
        // replacement whenever present, without changing ordinary workspaces.
        let documents = tx
            .prepare(
                "SELECT 1 FROM main.sqlite_schema WHERE name='local_documents'
             UNION ALL SELECT 1 FROM saved.sqlite_schema WHERE name='local_documents'",
            )?
            .exists([])?;
        if documents {
            tx.execute_batch(DOCUMENTS)?;
            tx.execute_batch(&DOCUMENTS.replacen("local_documents", "saved.local_documents", 1))?;
        }
        let tables = TABLES
            .iter()
            .copied()
            .chain(documents.then_some("local_documents"));
        for (lhs, rhs) in [("main", "saved"), ("saved", "main")] {
            if tx.prepare(&format!("SELECT type,name,sql FROM {lhs}.sqlite_schema WHERE name NOT LIKE 'sqlite_%'
                EXCEPT SELECT type,name,sql FROM {rhs}.sqlite_schema WHERE name NOT LIKE 'sqlite_%'"))?.exists([])? {
                return Err(INVALID);
            }
        }
        verify(&tx, "saved")?;
        let current: i64 =
            tx.query_row("SELECT revision FROM main.workspace WHERE id=1", [], |r| {
                r.get(0)
            })?;
        if revision != current {
            return Err(Failure(
                "Данные изменились. Обновите список перед восстановлением.",
            ));
        }
        // With the writer reservation held a second connection can read the exact pre-restore state.
        self.write_copy(&Connection::open_with_flags(
            &self.file,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?)?;
        // A remote Codex session may contain messages newer than the snapshot.
        tx.execute("DELETE FROM main.chat_sessions", [])?;
        // Never restore filesystem grants from a backup.
        tx.execute("DELETE FROM main.project_files", [])?;
        for table in tables.clone().rev() {
            tx.execute(&format!("DELETE FROM main.{table}"), [])?;
        }
        for table in tables {
            tx.execute(
                &format!("INSERT INTO main.{table} SELECT * FROM saved.{table} ORDER BY rowid"),
                [],
            )?;
        }
        tx.execute("UPDATE main.workspace SET revision=max(revision,?1)+1, edited=max(revision,?1)+1 WHERE id=1",[current])?;
        tx.execute_batch("UPDATE main.projects SET policy=(SELECT revision FROM main.workspace);
            UPDATE main.chats SET modified=(SELECT revision FROM main.workspace),task_revision=(SELECT revision FROM main.workspace);")?;
        verify(&tx, "main")?;
        let snapshot = self.snapshot(&tx)?;
        if snapshot.projects.is_empty() || snapshot.profiles.is_empty() {
            return Err(INVALID);
        }
        tx.commit()?;
        Ok(())
    }
}

#[test]
fn restores_v5_without_modifying_the_saved_copy() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("unused"),
    };
    let db = store.open().unwrap();
    db.execute_batch(
        "DROP TABLE chat_locations; DROP TABLE chat_folders;
        DROP TABLE turn_attachments; DROP TABLE project_files; DROP TABLE turn_details; PRAGMA user_version=5;",
    )
    .unwrap();
    let old = dir.path().join("old.sqlite");
    db.execute("VACUUM INTO ?1", [old.to_str().unwrap()])
        .unwrap();
    drop(db);
    let id = format!("{}-{}", "a".repeat(32), checksum(&old).unwrap());
    let saved = store.copies_dir().unwrap().join(format!("{id}.sqlite"));
    fs::rename(old, &saved).unwrap();
    let original = store.workspace().unwrap();
    store.restore(&id, original.revision).unwrap();
    assert_eq!(
        store.workspace().unwrap().projects[0].id,
        original.projects[0].id
    );
    assert_eq!(checksum(&saved).unwrap(), &id[33..]);
    let version: i64 = store
        .open()
        .unwrap()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, 7);
}

#[test]
fn restores_agent_memory_and_local_chat_even_into_a_clean_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("unused"),
    };
    let db = store.open().unwrap();
    let clean = store.backup().unwrap().remove(0);
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_documents (
            project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            section TEXT NOT NULL CHECK(section IN ('chat','agents')),
            version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project, section));
         INSERT INTO local_documents VALUES ('first','agents',3,'memory'),('first','chat',4,'history');",
    )
    .unwrap();
    let saved = store
        .backup()
        .unwrap()
        .into_iter()
        .find(|c| c.id != clean.id)
        .unwrap();
    for reset in [
        "UPDATE local_documents SET body='later'",
        "DROP TABLE local_documents",
    ] {
        db.execute_batch(reset).unwrap();
        store
            .restore(&saved.id, store.workspace().unwrap().revision)
            .unwrap();
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM local_documents WHERE project='first' AND
             ((section='agents' AND version=3 AND body='memory') OR
              (section='chat' AND version=4 AND body='history'))",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }
    store
        .restore(&clean.id, store.workspace().unwrap().revision)
        .unwrap();
    assert!(!db
        .prepare("SELECT 1 FROM local_documents")
        .unwrap()
        .exists([])
        .unwrap());
}
