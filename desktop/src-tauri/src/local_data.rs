//! Project-local documents, deliberately outside CLI history, pins and imports.
use crate::{
    domain::{Failure, Result},
    storage::Store,
    worker,
};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use tauri::State;

#[derive(Debug, Serialize)]
pub struct Document {
    version: i64,
    body: String,
    active: bool,
}

// Keep the table declaration identical to earlier agents builds. Restore uses
// the same definition for older schema-5 copies that predate local documents.
pub(crate) const CREATE_DOCUMENTS: &str = "CREATE TABLE IF NOT EXISTS local_documents (
            project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            section TEXT NOT NULL CHECK(section IN ('chat','agents')),
            version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project, section))";

impl Store {
    fn local_document(
        &self,
        project: &str,
        section: &str,
        change: Option<(i64, String)>,
        owner: Option<std::sync::Arc<crate::plan_runs::Lease>>,
    ) -> Result<Document> {
        self.write_document(project, section, change, owner, None)
    }

    fn write_document(
        &self,
        project: &str,
        section: &str,
        change: Option<(i64, String)>,
        owner: Option<std::sync::Arc<crate::plan_runs::Lease>>,
        incoming: Option<Vec<crate::memory::Incoming>>,
    ) -> Result<Document> {
        if incoming.is_some() && (section != "agents" || change.is_none() || owner.is_some()) {
            return Err(Failure("Импорт доступен только для остановленного плана."));
        }
        let _active = self.activity(false)?;
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if !matches!(section, "chat" | "agents")
            || !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1)",
                [project],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err(Failure("Локальный проект не найден."));
        }
        // Check ownership in the same transaction as the snapshot. A normal
        // editor holds a shared guard through commit. A runner holds its own
        // exclusive guard from the first checkpoint to the last.
        let observer = section == "agents" && owner.is_none();
        let guard = if observer {
            crate::plan_runs::guard(self, project, false)?
        } else {
            None
        };
        let active = observer && guard.is_none();
        let mut current = tx
            .query_row(
                "SELECT version,body FROM local_documents WHERE project=?1 AND section=?2",
                params![project, section],
                |r| {
                    Ok(Document {
                        version: r.get(0)?,
                        body: r.get(1)?,
                        active,
                    })
                },
            )
            .optional()?
            .unwrap_or(Document {
                version: 0,
                body: "{}".into(),
                active,
            });
        if let Some((version, body)) = change {
            if active {
                return Err(crate::plan_runs::BUSY);
            }
            if current.version != version {
                return Err(Failure("Данные изменились. Откройте раздел заново."));
            }
            if body.len() > 8 * 1024 * 1024
                || !serde_json::from_str::<serde_json::Value>(&body).is_ok_and(|v| v.is_object())
            {
                return Err(Failure("Данные повреждены или превышают 8 МБ."));
            }
            if let Some(items) = incoming {
                crate::memory::import_selected(&tx, project, &items)?;
            }
            current = Document {
                version: version + 1,
                body,
                active,
            };
            tx.execute("INSERT INTO local_documents(project,section,version,body) VALUES(?1,?2,?3,?4)
                ON CONFLICT(project,section) DO UPDATE SET version=excluded.version,body=excluded.body",
                params![project,section,current.version,current.body])?;
        }
        tx.commit()?;
        Ok(current)
    }
}

#[tauri::command]
pub async fn local_document(
    state: State<'_, Store>,
    runtime: State<'_, crate::chat::Runtime>,
    project: String,
    section: String,
    change: Option<(i64, String)>,
    plan_run: Option<String>,
    memory_import: Option<Vec<crate::memory::Incoming>>,
) -> Result<Document> {
    let owner = plan_run
        .map(|token| runtime.plans.hold(&token, &project))
        .transpose()?;
    worker(state, move |db| {
        if memory_import.is_some() {
            db.write_document(&project, &section, change, owner, memory_import)
        } else {
            db.local_document(&project, &section, change, owner)
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn memory_and_plan_import_are_one_version_checked_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("unused"),
        };
        let conn = db.open().unwrap();
        let items = |seen: serde_json::Value| {
            serde_json::from_value(serde_json::json!([
                {"source":"manual","author":"test","decision":"a","seen":seen},
                {"source":"manual","author":"test","decision":"b","seen":seen},
                {"source":"manual","author":"test","decision":"a","seen":seen}
            ]))
            .unwrap()
        };
        let write = |v, seen| {
            db.write_document(
                "first",
                "agents",
                Some((v, format!(r#"{{"revision":{v}}}"#))),
                None,
                Some(items(seen)),
            )
        };
        let count = || {
            conn.query_row(
                "SELECT COUNT(*) FROM project_memory WHERE project='first'",
                [],
                |row| row.get::<_, usize>(0),
            )
            .unwrap()
        };
        let refs = || {
            conn.prepare("SELECT id,version FROM project_memory WHERE project='first'").unwrap()
            .query_map([],|row|Ok(serde_json::json!({"id":row.get::<_,String>(0)?,"version":row.get::<_,String>(1)?}))).unwrap()
            .collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert!(write(1, serde_json::json!([])).is_err());
        assert_eq!(count(), 0);
        conn.execute_batch("CREATE TRIGGER reject_document BEFORE INSERT ON local_documents BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
        assert!(write(0, serde_json::json!([])).is_err());
        assert_eq!(count(), 0);
        conn.execute_batch("DROP TRIGGER reject_document").unwrap();
        assert_eq!(write(0, serde_json::json!([])).unwrap().version, 1);
        assert_eq!(count(), 2);
        let seen = serde_json::Value::Array(refs());
        assert!(write(1, serde_json::json!([])).is_err());
        assert_eq!(write(1, seen.clone()).unwrap().version, 2);
        assert_eq!(count(), 2);
        conn.execute(
            "UPDATE project_memory SET version='other', decision='edited' WHERE decision='a'",
            [],
        )
        .unwrap();
        assert!(write(2, seen).is_err());
        assert_eq!(
            db.local_document("first", "agents", None, None)
                .unwrap()
                .version,
            2
        );
        assert_eq!(
            write(2, serde_json::Value::Array(refs())).unwrap().version,
            3
        );
        assert_eq!(count(), 3);
        assert!(db
            .write_document(
                "first",
                "chat",
                Some((0, "{}".into())),
                None,
                Some(items(serde_json::json!([])))
            )
            .is_err());
    }

    #[test]
    fn a_crashed_owner_leaves_a_readable_checkpoint_and_releases_the_plan() {
        const CHILD: &str = "PULT_TEST_CHECKPOINT_CHILD";
        const BODY: &str = r#"{"revision":2,"tasks":[{"state":"done","answer":"saved"},{"state":"running","attempts":[{"number":1,"state":"running"}]}]}"#;
        if let Some(dir) = std::env::var_os(CHILD) {
            let root = std::path::PathBuf::from(dir);
            let store = Store {
                file: root.join("db"),
                source: root.join("unused"),
            };
            let runs = crate::plan_runs::Runs::default();
            let token = runs.begin(&store, "first".into(), "worker".into()).unwrap();
            let owner = runs.hold(&token, "first").unwrap();
            store
                .local_document("first", "agents", Some((0, BODY.into())), Some(owner))
                .unwrap();
            // Skip all destructors as when a worker disappears between attempts.
            std::process::exit(0);
        }
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("unused"),
        };
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "local_data::tests::a_crashed_owner_leaves_a_readable_checkpoint_and_releases_the_plan"])
            .env(CHILD, dir.path())
            .status().unwrap();
        assert!(status.success());
        let recovered = store.local_document("first", "agents", None, None).unwrap();
        assert!(!recovered.active);
        assert_eq!(recovered.version, 1);
        assert_eq!(recovered.body, BODY);
        assert!(store
            .local_document("first", "agents", Some((0, "{}".into())), None)
            .is_err());
        let runs = crate::plan_runs::Runs::default();
        let token = runs.begin(&store, "first".into(), "new".into()).unwrap();
        let owner = runs.hold(&token, "first").unwrap();
        let next = store
            .local_document(
                "first",
                "agents",
                Some((recovered.version, recovered.body)),
                Some(owner),
            )
            .unwrap();
        assert_eq!(next.version, 2);
        assert_eq!(next.body, BODY);
    }

    #[test]
    fn another_window_can_watch_but_cannot_replace_running_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("unused"),
        };
        let other = store.clone();
        let runs = crate::plan_runs::Runs::default();
        let token = runs.begin(&store, "first".into(), "main".into()).unwrap();
        let save = |version, body: &str| {
            store.local_document(
                "first",
                "agents",
                Some((version, body.into())),
                Some(runs.hold(&token, "first").unwrap()),
            )
        };
        save(0, r#"{"state":"running"}"#).unwrap();
        let read = || other.local_document("first", "agents", None, None).unwrap();
        assert!(read().active);
        assert!(other
            .local_document("first", "agents", Some((1, "{}".into())), None)
            .is_err());
        assert!(other
            .local_document("first", "chat", Some((0, "{}".into())), None)
            .is_ok());
        save(1, r#"{"answer":"ok"}"#).unwrap();
        assert!(read().active);
        runs.detach("main");
        let result = read();
        assert!(!result.active);
        assert_eq!(result.body, r#"{"answer":"ok"}"#);
        assert!(other
            .local_document("first", "agents", Some((1, "{}".into())), None)
            .is_err());
        assert!(other
            .local_document("first", "agents", Some((2, "{}".into())), None)
            .is_ok());
    }

    #[test]
    fn restore_preserves_both_local_sections_and_handles_pre_agents_copies() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("test.sqlite"),
            source: dir.path().join("legacy"),
        };
        // Simulate the schema in 0.9.0 before the first local model was used.
        db.open()
            .unwrap()
            .execute_batch("DROP TABLE local_documents")
            .unwrap();
        let legacy = rusqlite::Connection::open(&db.file).unwrap();
        db.write_copy(&legacy).unwrap();
        let before = db.copies().unwrap().remove(0).id;
        drop(legacy);
        let sections = [
            ("chat", r#"{"rows":["answer"]}"#),
            ("agents", r#"{"tasks":["task"]}"#),
        ];
        for (section, body) in sections {
            db.local_document("first", section, Some((0, body.into())), None)
                .unwrap();
        }
        let after = db
            .backup()
            .unwrap()
            .into_iter()
            .find(|item| item.id != before)
            .unwrap();
        db.restore(&before, 0).unwrap();
        for (section, _) in sections {
            assert_eq!(
                db.local_document("first", section, None, None)
                    .unwrap()
                    .body,
                "{}"
            );
        }
        let revision = db.workspace().unwrap().revision;
        db.restore(&after.id, revision).unwrap();
        for (section, body) in sections {
            assert_eq!(
                db.local_document("first", section, None, None)
                    .unwrap()
                    .body,
                body
            );
        }
    }

    #[test]
    fn separate_by_project_and_reject_stale_writes() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("test.sqlite"),
            source: dir.path().join("legacy"),
        };
        db.open()
            .unwrap()
            .execute("INSERT INTO projects(id,name) VALUES ('other','Other')", [])
            .unwrap();
        let body = r#"{"note":"one"}"#;
        db.local_document("first", "chat", Some((0, body.into())), None)
            .unwrap();
        assert_eq!(
            db.local_document("first", "chat", None, None).unwrap().body,
            body
        );
        assert!(db
            .local_document("first", "chat", Some((0, "{}".into())), None)
            .is_err());
        assert_eq!(
            db.local_document("other", "chat", None, None)
                .unwrap()
                .version,
            0
        );
        assert_eq!(
            db.local_document("first", "agents", None, None)
                .unwrap()
                .version,
            0
        );
        assert!(db.local_document("missing", "agents", None, None).is_err());
    }
}
