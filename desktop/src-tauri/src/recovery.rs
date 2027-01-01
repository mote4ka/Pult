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
    "turn_context_info",
    "agent_images",
    "local_documents",
    "personal_memory",
];

#[derive(Serialize)]
pub(crate) struct CopyInfo {
    pub id: String,
    pub created: u64,
    pub bytes: u64,
}

pub(crate) fn checksum(path: &Path) -> Result<String> {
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
    if version != 9
        || check != "ok"
        || db
            .prepare(&format!("PRAGMA {schema}.foreign_key_check"))?
            .exists([])?
    {
        return Err(INVALID);
    }
    Ok(())
}

// On Unix a descriptor duplicated during process creation can outlive the
// caller. Unlock the open file description explicitly instead of relying on
// the last descriptor being closed. Other clients have independent opens.
pub(crate) struct Activity(File);

impl Drop for Activity {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl Store {
    // Shared across Pult processes, automatically released on crash.
    pub(crate) fn activity(&self, exclusive: bool) -> Result<Activity> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.file.with_extension("activity"))
            .map_err(|_| ACCESS)?;
        loop {
            let result = if exclusive {
                lock.try_lock()
            } else {
                lock.try_lock_shared()
            };
            match result {
                Ok(()) => return Ok(Activity(lock)),
                Err(std::fs::TryLockError::WouldBlock) => return Err(BUSY),
                Err(std::fs::TryLockError::Error(e))
                    if e.kind() == std::io::ErrorKind::Interrupted =>
                {
                    continue
                }
                Err(_) => return Err(ACCESS),
            }
        }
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

    pub(crate) fn write_copy(&self, source: &Connection) -> Result<()> {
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
                return Err(Failure("База данных занята. Повторите создание копии."));
            }
            // Make the copy self-contained even when the source runs in WAL mode.
            let journal: String = copy.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
            if journal != "delete" {
                return Err(INVALID);
            }
            // A proposed source tree is local to this machine and short lived.
            copy.execute_batch(crate::chat::team::CREATE)?;
            copy.execute_batch("PRAGMA secure_delete=ON; DELETE FROM team_proposals;")?;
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

    pub(crate) fn backup_for_update(&self) -> Result<Activity> {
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
        if db.query_row("PRAGMA saved.user_version", [], |row| row.get::<_, i64>(0))? == 7 {
            db.execute_batch(
                &include_str!("../migrations/008_context_info.sql")
                    .replace("CREATE TABLE ", "CREATE TABLE saved.")
                    .replace("PRAGMA user_version", "PRAGMA saved.user_version"),
            )?;
        }
        if db.query_row("PRAGMA saved.user_version", [], |row| row.get::<_, i64>(0))? == 8 {
            db.execute_batch(
                &include_str!("../migrations/009_agent_permissions.sql")
                    .replace("CREATE TABLE ", "CREATE TABLE saved.")
                    .replace("PRAGMA user_version", "PRAGMA saved.user_version"),
            )?;
        }
        db.execute_batch(&include_str!("../migrations/009_extra_roots.sql").replace(
            "EXISTS project_extra_roots",
            "EXISTS saved.project_extra_roots",
        ))?;
        db.execute_batch(
            &include_str!("../migrations/profile_proxies.sql")
                .replace("EXISTS profile_proxies", "EXISTS saved.profile_proxies"),
        )?;
        db.execute_batch(&crate::local_data::CREATE_DOCUMENTS.replacen(
            "local_documents",
            "saved.local_documents",
            1,
        ))?;
        db.execute_batch(&crate::memory::CREATE.replacen(
            "personal_memory",
            "saved.personal_memory",
            1,
        ))?;
        // Older copies predate inline images. Migrate only the attached memory copy.
        db.execute_batch(
            &crate::agent_images::CREATE
                .replace("EXISTS agent_images", "EXISTS saved.agent_images"),
        )?;
        db.execute_batch(&crate::chat::antigravity::CREATE.replacen(
            "EXISTS agy_sessions",
            "EXISTS saved.agy_sessions",
            1,
        ))?;
        db.execute_batch(&crate::chat::team::CREATE.replacen(
            "EXISTS team_proposals",
            "EXISTS saved.team_proposals",
            1,
        ))?;
        for (lhs, rhs) in [("main", "saved"), ("saved", "main")] {
            if db.prepare(&format!("SELECT type,name,sql FROM {lhs}.sqlite_schema WHERE name NOT LIKE 'sqlite_%'
                EXCEPT SELECT type,name,sql FROM {rhs}.sqlite_schema WHERE name NOT LIKE 'sqlite_%'"))?.exists([])? {
                return Err(INVALID);
            }
        }
        verify(&db, "saved")?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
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
        tx.execute("DELETE FROM main.agy_sessions", [])?;
        tx.execute("DELETE FROM main.team_proposals", [])?;
        tx.execute("DELETE FROM main.chat_sessions", [])?;
        // Never restore filesystem grants from a backup.
        tx.execute("DELETE FROM main.agent_projects", [])?;
        tx.execute("DELETE FROM main.agent_defaults", [])?;
        tx.execute("DELETE FROM main.project_extra_roots", [])?;
        tx.execute("DELETE FROM main.project_files", [])?;
        for table in TABLES.iter().rev() {
            tx.execute(&format!("DELETE FROM main.{table}"), [])?;
        }
        for table in TABLES {
            tx.execute(
                &format!("INSERT INTO main.{table} SELECT * FROM saved.{table} ORDER BY rowid"),
                [],
            )?;
        }
        crate::memory::after_restore(&tx)?;
        // Never import a network route from a backup. Keep routes for the same local IDs.
        tx.execute(
            "DELETE FROM main.profile_proxies WHERE profile NOT IN (SELECT id FROM main.profiles)",
            [],
        )?;
        tx.execute("UPDATE main.workspace SET revision=max(revision,?1)+1, edited=max(revision,?1)+1 WHERE id=1",[current])?;
        tx.execute_batch("UPDATE main.projects SET policy=(SELECT revision FROM main.workspace);
            UPDATE main.chats SET modified=(SELECT revision FROM main.workspace),task_revision=(SELECT revision FROM main.workspace);")?;
        verify(&tx, "main")?;
        let snapshot = self.snapshot(&tx)?;
        if snapshot.projects.is_empty() {
            return Err(INVALID);
        }
        crate::chat::telegram::before_restore(self)?;
        crate::chat::night::before_restore(self)?;
        tx.commit()?;
        Ok(())
    }
}

#[test]
fn pending_edits_are_local_and_never_resurrected_from_backup() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("unused"),
    };
    let db = store.open().unwrap();
    db.execute_batch("INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
        VALUES(1,'first','codex','a','test','','ok','done','',10,'first');
        INSERT INTO team_proposals VALUES('old','first',1,9999999999,'draft-should-not-leave-workspace');").unwrap();
    let id = store.backup().unwrap().remove(0).id;
    let bytes = fs::read(store.copies_dir().unwrap().join(format!("{id}.sqlite"))).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("draft-should-not-leave-workspace"));
    assert!(db
        .prepare("SELECT 1 FROM team_proposals")
        .unwrap()
        .exists([])
        .unwrap());
    store
        .restore(&id, store.workspace().unwrap().revision)
        .unwrap();
    assert!(!db
        .prepare("SELECT 1 FROM team_proposals")
        .unwrap()
        .exists([])
        .unwrap());
}

#[test]
fn restores_reply_and_step_images_with_their_turn() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("unused"),
    };
    let db = store.open().unwrap();
    db.execute_batch(
        "INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
         VALUES(1,'first','codex','a','test','','ok','done','',10,'first');
         INSERT INTO agent_images VALUES
         ('step',1,NULL,x'0102',x'0304'), ('reply',1,'inline',x'0506',x'0708');",
    )
    .unwrap();
    let id = store.backup().unwrap().remove(0).id;
    db.execute_batch(
        "DELETE FROM agent_images;
         INSERT INTO agent_images VALUES('later',1,NULL,x'00',x'00');",
    )
    .unwrap();
    store
        .restore(&id, store.workspace().unwrap().revision)
        .unwrap();
    let rows: String = db
        .query_row(
            "SELECT group_concat(id || ':' || ifnull(delivery,'-') || ':' ||
             hex(thumbnail) || ':' || hex(preview), ',' ORDER BY id)
             FROM agent_images WHERE turn = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rows, "reply:inline:0506:0708,step:-:0102:0304");
}

#[test]
fn restores_v5_without_modifying_the_saved_copy() {
    restore_previous_copy(5);
}

#[test]
fn restores_v8_without_importing_old_folder_access() {
    restore_previous_copy(8);
}

#[cfg(test)]
fn restore_previous_copy(previous: i64) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("unused"),
    };
    let db = store.open().unwrap();
    db.execute_batch(
        "DROP TABLE team_proposals; DROP TABLE agent_images; DROP TABLE profile_proxies; DROP TABLE project_extra_roots; DROP TABLE agent_projects; DROP TABLE agent_defaults;",
    )
    .unwrap();
    if previous == 5 {
        db.execute_batch(
            "DROP TABLE turn_context_info; DROP TABLE chat_locations; DROP TABLE chat_folders;
             DROP TABLE turn_attachments; DROP TABLE project_files; DROP TABLE turn_details;",
        )
        .unwrap();
    } else {
        db.execute(
            "INSERT INTO project_files VALUES('first','previous','old')",
            [],
        )
        .unwrap();
    }
    db.execute(
        "UPDATE projects SET name='From backup' WHERE id='first'",
        [],
    )
    .unwrap();
    db.pragma_update(None, "user_version", previous).unwrap();
    let old = dir.path().join("old.sqlite");
    db.execute("VACUUM INTO ?1", [old.to_str().unwrap()])
        .unwrap();
    drop(db);
    let id = format!("{}-{}", "a".repeat(32), checksum(&old).unwrap());
    let saved = store.copies_dir().unwrap().join(format!("{id}.sqlite"));
    fs::rename(old, &saved).unwrap();
    store
        .open()
        .unwrap()
        .execute("UPDATE projects SET name='Newer' WHERE id='first'", [])
        .unwrap();
    let original = store.workspace().unwrap();
    store.restore(&id, original.revision).unwrap();
    let restored = store.workspace().unwrap();
    assert_eq!(restored.projects[0].name, "From backup");
    assert!(restored.projects[0].files.is_none());
    assert_eq!(restored.projects[0].id, original.projects[0].id);
    assert_eq!(checksum(&saved).unwrap(), &id[33..]);
    let version: i64 = store
        .open()
        .unwrap()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, 9);
}

#[cfg(all(test, unix))]
#[test]
fn duplicated_descriptor_does_not_keep_finished_activity_locked() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("workspace.sqlite"),
        source: dir.path().join("legacy"),
    };
    // Model a concurrent fork before exec closes inherited descriptors.
    let request = store.activity(false).unwrap();
    let inherited = request.0.try_clone().unwrap();
    let other_window = store.activity(false).unwrap();
    drop(request);
    assert!(store.backup().is_err());
    drop(other_window);
    let backup = store.backup_for_update().unwrap();
    let installer_copy = backup.0.try_clone().unwrap();
    assert!(store.activity(false).is_err());
    drop(backup);
    assert!(store.activity(false).is_ok());
    drop((inherited, installer_copy));
}
