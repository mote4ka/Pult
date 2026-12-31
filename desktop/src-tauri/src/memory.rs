//! Project decisions are separate from queue snapshots. Only explicit, versioned
//! selections can extend a reviewed prompt. No entry is added to chat by default.
pub(crate) mod source;
use crate::{
    domain::{Failure, Result},
    storage::Store,
    worker,
};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

pub(crate) const CREATE: &str = "CREATE TABLE IF NOT EXISTS project_memory (
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL, version TEXT NOT NULL,
    decision TEXT NOT NULL, source TEXT NOT NULL, author TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'project' CHECK(visibility='project'),
    PRIMARY KEY(project,id))";

const PROJECT_ENTRIES: &str =
    "SELECT * FROM project_memory WHERE project=?1 AND visibility='project'
    ORDER BY updated DESC,rowid DESC";
const STALE: Failure = Failure("Записи изменились. Обновите память проекта и проверьте выбор.");
const INVALID: Failure = Failure("Проверьте текст решения, источник и автора.");

#[derive(Serialize, Debug)]
pub struct Entry {
    id: String,
    version: String,
    decision: String,
    source: String,
    author: String,
    created: i64,
    updated: i64,
    visibility: String,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Reference {
    id: String,
    version: String,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub project: String,
    pub model: String,
    records: Vec<Reference>,
    #[serde(default)]
    all: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    brief: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Change {
    Save {
        original: Option<Reference>,
        decision: String,
        source: String,
        author: String,
    },
    Delete {
        original: Reference,
    },
}

fn row(r: &Row<'_>) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: r.get("id")?,
        version: r.get("version")?,
        decision: r.get("decision")?,
        source: r.get("source")?,
        author: r.get("author")?,
        created: r.get("created")?,
        updated: r.get("updated")?,
        visibility: r.get("visibility")?,
    })
}

impl Entry {
    fn context(&self) -> String {
        format!("\n\n[{} · {}]\n{}", self.source, self.author, self.decision)
    }
}

impl Selection {
    // Project briefs can be edited in the preview. The one-use approval binds
    // the final text, recipient and model. Recheck the inputs independently.
    pub fn verify_handoff(&self, db: &Connection, project: &str, text: Option<&str>) -> Result<()> {
        let Some(revision) = &self.brief else {
            return self.verify(db, project, text);
        };
        if self.project != project
            || self.model.is_empty()
            || self.all
            || !self.records.is_empty()
            || text.is_some_and(|body| body.trim().is_empty() || body.encode_utf16().count() > 8000)
            || source::project_revision(db, project)? != *revision
        {
            return Err(STALE);
        }
        Ok(())
    }

    pub fn verify_project(&self, project: &str) -> Result<()> {
        if self.project != project || self.brief.is_some() {
            return Err(STALE);
        }
        Ok(())
    }

    pub fn verify(&self, db: &Connection, project: &str, text: Option<&str>) -> Result<()> {
        self.verify_project(project)?;
        if self.model.is_empty() {
            return Err(STALE);
        }
        if self.all {
            // One ordered read also catches new entries, including a first
            // entry added after reviewing a plan with an empty library.
            let mut query = db.prepare(PROJECT_ENTRIES)?;
            let mut rows = query.query_map([project], row)?;
            let mut block = String::new();
            let mut units = 0;
            for reference in &self.records {
                let entry = rows.next().transpose()?.ok_or(STALE)?;
                if entry.id != reference.id || entry.version != reference.version {
                    return Err(STALE);
                }
                let part = entry.context();
                units += part.encode_utf16().count();
                if units > 32_000 {
                    return Err(STALE);
                }
                block.push_str(&part);
            }
            if rows.next().is_some() || text.is_some_and(|body| !body.ends_with(&block)) {
                return Err(STALE);
            }
            return Ok(());
        }
        if !(1..=12).contains(&self.records.len()) {
            return Err(STALE);
        }
        let mut stmt = db.prepare("SELECT * FROM project_memory WHERE project=?1 AND id=?2 AND version=?3 AND visibility='project'")?;
        let mut block = String::new();
        for reference in &self.records {
            let entry = stmt
                .query_row(params![project, reference.id, reference.version], row)
                .optional()?
                .ok_or(STALE)?;
            block.push_str(&entry.context());
        }
        if text.is_some_and(|body| !body.ends_with(&block)) {
            return Err(STALE);
        }
        Ok(())
    }
}

fn fields<'a>(
    decision: &'a str,
    source: &'a str,
    author: &'a str,
) -> Result<(&'a str, &'a str, &'a str)> {
    let (body, src, by) = (decision.trim(), source.trim(), author.trim());
    if [(body, 8000), (src, 300), (by, 120)]
        .iter()
        .any(|(value, max)| {
            value.is_empty() || value.contains('\0') || value.encode_utf16().count() > *max
        })
    {
        return Err(INVALID);
    }
    Ok((body, src, by))
}

// These references come exclusively from the receiving device's preview.
// An incoming packet cannot specify an id, a version, or a target project.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Incoming {
    decision: String,
    source: String,
    author: String,
    seen: Vec<Reference>,
}

pub(crate) fn import_selected(
    tx: &rusqlite::Transaction<'_>,
    project: &str,
    items: &[Incoming],
) -> Result<()> {
    if !(1..=12).contains(&items.len()) {
        return Err(INVALID);
    }
    let mut pending = std::collections::BTreeSet::new();
    let mut query=tx.prepare("SELECT id,version,decision FROM project_memory WHERE project=?1 AND source=?2 AND author=?3 AND visibility='project'")?;
    for item in items {
        let (body, source, author) = fields(&item.decision, &item.source, &item.author)?;
        let mut expected = item
            .seen
            .iter()
            .map(|r| (r.id.clone(), r.version.clone()))
            .collect::<std::collections::BTreeSet<_>>();
        if expected.len() != item.seen.len() {
            return Err(INVALID);
        }
        let mut rows = query.query(params![project, source, author])?;
        let mut exists = false;
        while let Some(row) = rows.next()? {
            if !expected.remove(&(row.get(0)?, row.get(1)?)) {
                return Err(STALE);
            }
            exists |= row.get::<_, String>(2)? == body;
        }
        if !expected.is_empty() {
            return Err(STALE);
        }
        if !exists {
            pending.insert((body, source, author));
        }
    }
    for (body, source, author) in pending {
        tx.execute(
            "INSERT INTO project_memory(project,id,version,decision,source,author,created,updated)
            VALUES(?1,?2,?3,?4,?5,?6,unixepoch(),unixepoch())",
            params![
                project,
                Uuid::new_v4().to_string(),
                Uuid::new_v4().to_string(),
                body,
                source,
                author
            ],
        )?;
    }
    Ok(())
}

impl Store {
    fn memory(&self, project: &str, change: Option<Change>) -> Result<Vec<Entry>> {
        let _activity = self.activity(false)?;
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !tx
            .prepare("SELECT 1 FROM projects WHERE id=?1")?
            .exists([project])?
        {
            return Err(STALE);
        }
        match change {
            Some(Change::Delete { original }) => {
                if tx.execute(
                    "DELETE FROM project_memory WHERE project=?1 AND id=?2 AND version=?3",
                    params![project, original.id, original.version],
                )? != 1
                {
                    return Err(STALE);
                }
            }
            Some(Change::Save {
                original,
                decision,
                source,
                author,
            }) => {
                let (body, src, by) = fields(&decision, &source, &author)?;
                let version = Uuid::new_v4().to_string();
                if let Some(old) = original {
                    if tx.execute("UPDATE project_memory SET decision=?1, source=?2, author=?3, version=?4, updated=unixepoch()
                        WHERE project=?5 AND id=?6 AND version=?7",params![body,src,by,version,project,old.id,old.version])? != 1 {
                        return Err(STALE);
                    }
                } else {
                    tx.execute("INSERT INTO project_memory(project,id,version,decision,source,author,created,updated)
                        VALUES(?1,?2,?3,?4,?5,?6,unixepoch(),unixepoch())",
                        params![project,Uuid::new_v4().to_string(),version,body,src,by])?;
                }
            }
            None => {}
        }
        let entries = tx
            .prepare(PROJECT_ENTRIES)?
            .query_map([project], row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        tx.commit()?;
        Ok(entries)
    }
}

#[tauri::command]
pub async fn project_memory(
    state: State<'_, Store>,
    project: String,
    change: Option<Change>,
) -> Result<Vec<Entry>> {
    worker(state, move |db| db.memory(&project, change)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference(entry: &Entry) -> Reference {
        Reference {
            id: entry.id.clone(),
            version: entry.version.clone(),
        }
    }
    fn save(original: Option<Reference>, text: &str) -> Option<Change> {
        Some(Change::Save {
            original,
            decision: text.into(),
            source: "test".into(),
            author: "me".into(),
        })
    }
    pub(super) fn store(dir: &tempfile::TempDir) -> Store {
        Store {
            file: dir.path().join("test.sqlite"),
            source: dir.path().join("legacy"),
        }
    }

    #[test]
    fn reviewed_brief_expires_inside_the_handoff_transaction_and_cannot_run_as_agent_memory() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = store(&dir).open().unwrap();
        let mut brief = Selection {
            project: "first".into(),
            model: "test".into(),
            records: vec![],
            all: false,
            brief: Some(source::project_revision(&db, "first").unwrap()),
        };
        brief.verify_handoff(&db, "first", Some("edited")).unwrap();
        assert!(brief.verify_handoff(&db, "other", None).is_err());
        assert!(brief
            .verify_handoff(&db, "first", Some(&"😀".repeat(4001)))
            .is_err());
        assert!(brief.verify(&db, "first", None).is_err());
        brief.all = true;
        assert!(brief.verify_handoff(&db, "first", None).is_err());
        brief.all = false;
        let tx = db.transaction().unwrap();
        brief.verify_handoff(&tx, "first", None).unwrap();
        tx.execute("UPDATE projects SET note='updated' WHERE id='first'", [])
            .unwrap();
        assert!(brief.verify_handoff(&tx, "first", None).is_err());
    }

    #[test]
    fn shared_snapshot_requires_every_current_entry_in_reviewed_order() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        let conn = db.open().unwrap();
        let mut shared = Selection {
            project: "first".into(),
            model: "local".into(),
            records: vec![],
            all: true,
            brief: None,
        };
        shared.verify(&conn, "first", Some("task")).unwrap();
        for index in 0..13 {
            db.memory("first", save(None, &index.to_string())).unwrap();
        }
        assert!(shared.verify(&conn, "first", Some("task")).is_err());
        let entries = db.memory("first", None).unwrap();
        shared.records = entries.iter().map(reference).collect();
        let mut prompt = "task".to_owned();
        for entry in &entries {
            prompt.push_str(&format!("\n\n[test · me]\n{}", entry.decision));
        }
        shared.verify(&conn, "first", Some(&prompt)).unwrap();
        assert!(shared.verify(&conn, "other", None).is_err());
        assert!(shared.verify(&conn, "first", Some("tampered")).is_err());
        shared.all = false;
        assert!(shared.verify(&conn, "first", Some(&prompt)).is_err());
        shared.all = true;
        shared.records.swap(1, 2);
        assert!(shared.verify(&conn, "first", None).is_err());
        shared.records.swap(1, 2);
        db.memory("first", save(Some(reference(&entries[0])), "edited"))
            .unwrap();
        assert!(shared.verify(&conn, "first", None).is_err());
        shared.records = db
            .memory("first", None)
            .unwrap()
            .iter()
            .map(reference)
            .collect();
        db.memory("first", save(None, "added")).unwrap();
        assert!(shared.verify(&conn, "first", None).is_err());
    }

    #[test]
    fn isolate_projects_and_reject_stale_edits_and_approvals() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        db.open()
            .unwrap()
            .execute("INSERT INTO projects(id,name) VALUES('other','Other')", [])
            .unwrap();
        let first = db.memory("first", save(None, "one")).unwrap().remove(0);
        assert!(db.memory("other", None).unwrap().is_empty());
        assert!(db
            .memory("other", save(Some(reference(&first)), "cross"))
            .is_err());
        assert!(db
            .memory(
                "other",
                Some(Change::Delete {
                    original: reference(&first)
                })
            )
            .is_err());
        let selection = Selection {
            project: "first".into(),
            model: "local".into(),
            records: vec![reference(&first)],
            all: false,
            brief: None,
        };
        let connection = db.open().unwrap();
        selection
            .verify(&connection, "first", Some("task\n\n[test · me]\none"))
            .unwrap();
        assert!(selection
            .verify(&connection, "first", Some("tampered"))
            .is_err());
        assert!(selection.verify(&connection, "other", None).is_err());
        let edited = db
            .memory("first", save(Some(reference(&first)), "two"))
            .unwrap()
            .remove(0);
        assert!(selection.verify(&connection, "first", None).is_err());
        assert!(db
            .memory("first", save(Some(reference(&first)), "stale"))
            .is_err());
        assert!(db
            .memory(
                "first",
                Some(Change::Delete {
                    original: reference(&first)
                })
            )
            .is_err());
        assert_eq!(
            store(&dir).memory("first", None).unwrap()[0].decision,
            "two"
        );
        let current = Selection {
            records: vec![reference(&edited)],
            ..selection
        };
        assert!(db
            .memory(
                "first",
                Some(Change::Delete {
                    original: reference(&edited)
                })
            )
            .unwrap()
            .is_empty());
        assert!(current.verify(&connection, "first", None).is_err());
    }

    #[test]
    fn web_summary_survives_reopen_and_can_be_selected_by_an_agent() {
        let dir = tempfile::tempdir().unwrap();
        let body = "Добавлен экспорт.\n\nСледующий шаг\nПроверить CSV.";
        let first = store(&dir);
        first.memory("first", save(None, "unselected")).unwrap();
        first
            .memory(
                "first",
                Some(Change::Save {
                    original: None,
                    decision: body.into(),
                    source: "Итог работы".into(),
                    author: "Web 1".into(),
                }),
            )
            .unwrap();
        drop(first);
        let second = store(&dir);
        let entries = second.memory("first", None).unwrap();
        assert_eq!(entries.len(), 2);
        let summary = &entries[0];
        assert_eq!(summary.decision, body);
        let selected = Selection {
            project: "first".into(),
            model: "agent".into(),
            records: vec![reference(summary)],
            all: false,
            brief: None,
        };
        let prompt = format!("Review\n\n[Итог работы · Web 1]\n{body}");
        selected
            .verify(&second.open().unwrap(), "first", Some(&prompt))
            .unwrap();
        second
            .memory("first", save(Some(reference(summary)), "revised"))
            .unwrap();
        assert!(selected
            .verify(&second.open().unwrap(), "first", Some(&prompt))
            .is_err());
    }

    #[test]
    fn restore_with_and_without_memory_preserves_agent_documents() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        let conn = db.open().unwrap();
        conn.execute_batch("INSERT INTO local_documents VALUES('first','agents',1,'{\"memory\":\"note\",\"tasks\":[\"result\"]}'); DROP TABLE project_memory;").unwrap();
        db.write_copy(&conn).unwrap();
        drop(conn);
        let before = db.copies().unwrap().remove(0).id;
        db.memory("first", save(None, "one")).unwrap();
        let after = db
            .backup()
            .unwrap()
            .into_iter()
            .find(|item| item.id != before)
            .unwrap();
        db.restore(&before, 0).unwrap();
        assert!(db.memory("first", None).unwrap().is_empty());
        db.restore(&after.id, db.workspace().unwrap().revision)
            .unwrap();
        assert_eq!(db.memory("first", None).unwrap()[0].decision, "one");
        let body: String = db
            .open()
            .unwrap()
            .query_row(
                "SELECT body FROM local_documents WHERE project='first' AND section='agents'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(body, r#"{"memory":"note","tasks":["result"]}"#);
    }
}
