use crate::domain::{Failure, Result};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags,
};
use std::path::Path;

pub fn snapshot(source: &Path, db: &mut Connection) -> Result<()> {
    if !source.is_file() {
        return Err(Failure("База этапа 0 не найдена."));
    }
    let src = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    src.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    db.execute_batch("ATTACH DATABASE ':memory:' AS legacy")?;
    {
        let copy = Backup::new_with_names(&src, "main", db, "legacy")?;
        if copy.step(-1)? != StepResult::Done {
            return Err(Failure("База занята. Завершите диалог и повторите импорт."));
        }
    }
    let integrity: String = db.query_row("PRAGMA legacy.quick_check", [], |row| row.get(0))?;
    let version: i64 = db.query_row("PRAGMA legacy.user_version", [], |row| row.get(0))?;
    let tables: i64 = db.query_row(
        "SELECT COUNT(*) FROM legacy.sqlite_schema WHERE type='table'
        AND name IN ('profiles','projects','turns','sessions')",
        [],
        |row| row.get(0),
    )?;
    if version != 0 || integrity != "ok" || tables != 4 {
        return Err(Failure(
            "Формат исходной базы не поддерживается. Данные не изменены.",
        ));
    }
    Ok(())
}

pub fn copy_records(db: &Connection) -> Result<()> {
    let (version, done): (i64, bool) = db.query_row(
        "SELECT revision,imported FROM workspace WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if done {
        return Err(Failure("История уже импортирована."));
    }
    if db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM legacy.projects)",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Failure("В исходной базе нет проектов."));
    }
    // Only the untouched default rows can be replaced. On later imports keep user changes.
    // Local chat and queue saves do not increment the workspace revision.
    let has_local: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM main.local_documents) OR EXISTS(SELECT 1 FROM main.project_memory)",
        [],
        |r| r.get(0),
    )?;
    if version == 0 && !has_local {
        db.execute_batch("DELETE FROM main.projects; DELETE FROM main.profiles;")?;
    }
    // Schema 9 uses 'claude' as its only inactive provider. Archive local
    // transcripts with their original IDs and names, never as Codex logins.
    db.execute_batch(
        "
        INSERT INTO main.profiles(id,name,provider,enabled)
            SELECT 'legacy:'||id,
                CASE provider WHEN 'ollama' THEN 'Ollama · '||name ELSE name END,
                CASE provider WHEN 'ollama' THEN 'claude' ELSE provider END,
                CASE provider WHEN 'ollama' THEN 0 ELSE enabled END
            FROM legacy.profiles ORDER BY rowid;
        INSERT INTO main.projects(id,name,note,restricted)
            SELECT 'legacy:'||id,name,note,1 FROM legacy.projects ORDER BY rowid;
        INSERT INTO main.chats(id,project,title,updated)
            SELECT 'legacy:'||p.id,'legacy:'||p.id,
                coalesce((SELECT substr(trim(text),1,60) FROM legacy.turns WHERE project=p.id ORDER BY id LIMIT 1),''),
                coalesce((SELECT max(created) FROM legacy.turns WHERE project=p.id),0) FROM legacy.projects p;
        CREATE TEMP TABLE id_offset AS SELECT coalesce(max(id),0) AS n FROM main.turns;
        INSERT INTO main.turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
            SELECT id+(SELECT n FROM id_offset),'legacy:'||project,'legacy:'||profile,identity,text,context,answer,
                CASE state WHEN 'pending' THEN 'stopped' ELSE state END,
                CASE state WHEN 'pending' THEN 'Запрос прерван до переноса.' ELSE error END,created,'legacy:'||project
            FROM legacy.turns;
        INSERT INTO main.archived_sessions(project,profile,identity,session,seen)
            SELECT 'legacy:'||project,'legacy:'||profile,identity,session,seen+(SELECT n FROM id_offset) FROM legacy.sessions;
        UPDATE main.workspace SET imported=1 WHERE id=1;",
    )?;
    let invalid:bool=db.query_row(
        "SELECT EXISTS(SELECT 1 FROM archived_sessions s JOIN main.turns t ON t.id=s.seen
            WHERE t.profile<>s.profile OR t.project<>s.project OR t.identity<>s.identity OR t.state<>'done')
         OR (SELECT COUNT(*) FROM main.turns WHERE project LIKE 'legacy:%')<>(SELECT COUNT(*) FROM legacy.turns)",
        [],|r|r.get(0))?;
    if invalid {
        return Err(Failure("Нарушена связь ходов и сессий. Импорт отменён."));
    }
    Ok(())
}
