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
}

impl Store {
    fn local_document(
        &self,
        project: &str,
        section: &str,
        change: Option<(i64, String)>,
    ) -> Result<Document> {
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // Additive extension. Earlier Desktop versions can still open this database.
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS local_documents (
            project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            section TEXT NOT NULL CHECK(section IN ('chat','agents')),
            version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project, section))",
        )?;
        if !matches!(section, "chat" | "agents")
            || !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1)",
                [project],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err(Failure("Локальный проект не найден."));
        }
        let mut current = tx
            .query_row(
                "SELECT version,body FROM local_documents WHERE project=?1 AND section=?2",
                params![project, section],
                |r| {
                    Ok(Document {
                        version: r.get(0)?,
                        body: r.get(1)?,
                    })
                },
            )
            .optional()?
            .unwrap_or(Document {
                version: 0,
                body: "{}".into(),
            });
        if let Some((version, body)) = change {
            if current.version != version {
                return Err(Failure("Данные изменились. Откройте раздел заново."));
            }
            if body.len() > 8 * 1024 * 1024
                || !serde_json::from_str::<serde_json::Value>(&body).is_ok_and(|v| v.is_object())
            {
                return Err(Failure("Данные повреждены или превышают 8 МБ."));
            }
            current = Document {
                version: version + 1,
                body,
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
    project: String,
    section: String,
    change: Option<(i64, String)>,
) -> Result<Document> {
    worker(state, move |db| {
        db.local_document(&project, &section, change)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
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
        db.local_document("first", "chat", Some((0, body.into())))
            .unwrap();
        assert_eq!(db.local_document("first", "chat", None).unwrap().body, body);
        assert!(db
            .local_document("first", "chat", Some((0, "{}".into())))
            .is_err());
        assert_eq!(db.local_document("other", "chat", None).unwrap().version, 0);
        assert_eq!(
            db.local_document("first", "agents", None).unwrap().version,
            0
        );
        assert!(db.local_document("missing", "agents", None).is_err());
    }
}
