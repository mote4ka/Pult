//! Read a bounded, consistent snapshot for a local draft. Never read prompts,
//! account data, attachments, injected context, tool logs or partial answers.
use super::{worker, Result, State, Store, STALE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct Source {
    revision: String,
    name: String,
    note: String,
    entries: Vec<String>,
    chats: Vec<Chat>,
}

#[derive(Serialize)]
struct Chat {
    title: String,
    goal: String,
    decisions: String,
    next: String,
    answers: Vec<String>,
}

fn read(db: &Connection, project: &str, chat: Option<&str>) -> Result<Source> {
    let (name, note) = db
        .query_row(
            "SELECT name, CASE WHEN ?2 IS NULL THEN note ELSE '' END FROM projects WHERE id=?1",
            params![project, chat],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or(STALE)?;
    let mut entries = Vec::new();
    let mut versions = Vec::<(String, String)>::new();
    if chat.is_none() {
        entries = db
            .prepare(
                "SELECT decision,id,version FROM project_memory WHERE project=?1 AND visibility='project'
             ORDER BY updated DESC, rowid DESC LIMIT 3",
            )?
            .query_map([project], |row| {
                versions.push((row.get(1)?, row.get(2)?));
                row.get(0)
            })?
            .collect::<rusqlite::Result<_>>()?;
    }
    let mut candidates = db.prepare(
        "SELECT id,title,goal,decisions,next_step FROM chats c
         WHERE project=?1 AND archived=0 AND (id=?2 OR (?2 IS NULL AND
            (goal<>'' OR decisions<>'' OR next_step<>'' OR EXISTS (
                SELECT 1 FROM turns WHERE chat=c.id AND project=?1 AND state='done' AND trim(answer)<>''))))
         ORDER BY updated DESC, rowid DESC LIMIT 3",
    )?;
    let mut answers = db.prepare(
        "SELECT CASE WHEN length(answer)>16000 THEN substr(answer,1,12000)||char(10)||'…'||char(10)||substr(answer,-4000)
                ELSE answer END,id FROM turns
         WHERE chat=?1 AND project=?2 AND state='done' AND trim(answer)<>''
         ORDER BY id DESC LIMIT ?3",
    )?;
    let mut chats = Vec::new();
    let mut chat_ids = Vec::new();
    let mut turn_ids = Vec::<i64>::new();
    let mut rows = candidates.query(params![project, chat])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let limit = if chat.is_some() { 3 } else { 1 };
        chats.push(Chat {
            title: row.get(1)?,
            goal: row.get(2)?,
            decisions: row.get(3)?,
            next: row.get(4)?,
            answers: answers
                .query_map(params![id, project, limit], |r| {
                    turn_ids.push(r.get(1)?);
                    r.get(0)
                })?
                .collect::<rusqlite::Result<_>>()?,
        });
        chat_ids.push(id);
    }
    if chat.is_some() && chats.is_empty() {
        return Err(STALE);
    }
    // Bind the preview to the exact inputs, including a replacement with the
    // same text. Unrelated workspace changes must not invalidate a draft.
    let snapshot = serde_json::to_string(&(
        project, chat, versions, chat_ids, turn_ids, &name, &note, &entries, &chats,
    ))
    .map_err(|_| STALE)?;
    Ok(Source {
        revision: crate::providers::digest(&snapshot),
        name,
        note,
        entries,
        chats,
    })
}

pub(super) fn project_revision(db: &Connection, project: &str) -> Result<String> {
    if !db.is_autocommit() {
        return Ok(read(db, project, None)?.revision);
    }
    let tx = db.unchecked_transaction()?;
    let revision = read(&tx, project, None)?.revision;
    tx.commit()?;
    Ok(revision)
}

#[tauri::command]
pub(crate) async fn memory_source(
    state: State<'_, Store>,
    project: String,
    chat: Option<String>,
) -> Result<Source> {
    worker(state, move |store| {
        let _guard = store.activity(false)?;
        let mut db = store.open()?;
        let tx = db.transaction()?;
        let source = read(&tx, &project, chat.as_deref())?;
        tx.commit()?;
        Ok(source)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_sources_to_requested_project_and_completed_replies() {
        let dir = tempfile::tempdir().unwrap();
        let store = super::super::tests::store(&dir);
        let db = store.open().unwrap();
        db.execute_batch(
            "UPDATE projects SET note='plan' WHERE id='first';
             INSERT INTO projects(id,name) VALUES('other','Other');
             UPDATE chats SET title='Test',next_step='verify' WHERE id='first';
             INSERT INTO chats(id,project,archived) VALUES('hidden','first',1),('away','other',0);
             INSERT INTO project_memory VALUES('first','m','v','decision','manual','user',1,1,'project');
             INSERT INTO project_memory VALUES('other','n','v','private','manual','user',1,1,'project');",
        ).unwrap();
        for (id, project, status, answer) in [
            ("first", "first", "done", "old"),
            ("first", "first", "done", "one"),
            ("first", "first", "done", "two"),
            ("first", "first", "done", "three"),
            ("first", "first", "failed", "private"),
            ("first", "first", "stopped", "private"),
            ("hidden", "first", "done", "private"),
            ("away", "other", "done", "private"),
        ] {
            db.execute(
                "INSERT INTO turns(chat,project,profile,identity,text,context,answer,state,error,created)
                 VALUES(?1,?2,'codex','private','private','private',?4,?3,'',1)",
                params![id,project,status,answer],
            ).unwrap();
        }
        let single = read(&db, "first", Some("first")).unwrap();
        assert!(single.entries.is_empty() && single.note.is_empty());
        assert_eq!(single.chats[0].answers, ["three", "two", "one"]);
        assert_eq!(single.chats[0].next, "verify");
        let all = read(&db, "first", None).unwrap();
        assert_eq!(all.note, "plan");
        assert_eq!(all.entries, ["decision"]);
        assert_eq!(all.chats.len(), 1);
        assert_eq!(all.chats[0].answers, ["three"]);
        assert!(!serde_json::to_string(&all).unwrap().contains("private"));
        assert!(read(&db, "first", Some("hidden")).is_err());
        assert!(read(&db, "first", Some("away")).is_err());
        assert!(read(&db, "missing", None).is_err());
        assert_ne!(single.revision, all.revision);
        db.execute_batch(
            "UPDATE projects SET note='elsewhere' WHERE id='other';
                          UPDATE turns SET answer='skip' WHERE state='failed' OR chat='hidden'",
        )
        .unwrap();
        assert_eq!(all.revision, project_revision(&db, "first").unwrap());
        let mut previous = all.revision;
        for update in [
            "UPDATE project_memory SET version='v2' WHERE project='first'",
            "UPDATE projects SET note='changed' WHERE id='first'",
            "UPDATE chats SET next_step='done' WHERE id='first'",
            "UPDATE turns SET answer='changed' WHERE state='done' AND chat='first'",
            "UPDATE chats SET archived=1 WHERE id='first'",
        ] {
            db.execute(update, []).unwrap();
            let current = project_revision(&db, "first").unwrap();
            assert_ne!(previous, current);
            previous = current;
        }
    }
}
