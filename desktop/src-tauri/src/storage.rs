use crate::domain::{label, Change, Failure, Profile, Project, Result, Snapshot, Turn};
use rusqlite::{params, Connection, TransactionBehavior};
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Clone)]
pub struct Store {
    pub file: PathBuf,
    pub source: PathBuf,
}

fn require(changed: usize) -> Result<()> {
    if changed == 1 {
        Ok(())
    } else {
        Err(Failure("Запись не найдена. Обновите список."))
    }
}

pub(crate) fn permitted(
    db: &Connection,
    project: &str,
    profile: &str,
    check_pool: bool,
) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects p JOIN profiles f ON f.id=?2 WHERE p.id=?1 AND f.provider='codex'
         AND (f.enabled=1 OR ?3=0) AND (p.restricted=0 OR EXISTS(
             SELECT 1 FROM access WHERE project=p.id AND profile=f.id)))",
        params![project, profile, check_pool],
        |r| r.get(0),
    )?)
}

fn unique_name(db: &Connection, change: &Change) -> Result<()> {
    let (query, name, id) = match change {
        Change::CreateProject { name } | Change::RenameProject { name, .. } => (
            "SELECT name FROM projects WHERE id<>?1",
            name,
            if let Change::RenameProject { id, .. } = change {
                id.as_str()
            } else {
                ""
            },
        ),
        Change::CreateProfile { name, .. } | Change::RenameProfile { name, .. } => (
            "SELECT name FROM profiles WHERE id<>?1",
            name,
            if let Change::RenameProfile { id, .. } = change {
                id.as_str()
            } else {
                ""
            },
        ),
        _ => return Ok(()),
    };
    let key = label(name)?.to_lowercase();
    let mut statement = db.prepare(query)?;
    let mut rows = statement.query([id])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(0)?.trim().to_lowercase() == key {
            return Err(Failure("Это название уже занято. Выберите другое."));
        }
    }
    Ok(())
}

fn edit(db: &Connection, change: Change) -> Result<()> {
    unique_name(db, &change)?;
    match change {
        Change::CreateProject { name } => {
            db.execute(
                "INSERT INTO projects(id,name) VALUES (?1,?2)",
                params![Uuid::new_v4().to_string(), label(&name)?],
            )?;
        }
        Change::RenameProject { id, name } => {
            require(db.execute(
                "UPDATE projects SET name=?2 WHERE id=?1",
                params![id, label(&name)?],
            )?)?;
        }
        Change::Note { project, text } => {
            if text.encode_utf16().count() > 12000 {
                return Err(Failure("Заметка ограничена 12 000 знаками."));
            }
            require(db.execute(
                "UPDATE projects SET note=?2 WHERE id=?1",
                params![project, text],
            )?)?;
        }
        Change::CreateProfile { provider, name } => {
            if provider != "codex" {
                return Err(Failure("Неизвестный сервис."));
            }
            db.execute(
                "INSERT INTO profiles(id,provider,name,enabled) VALUES (?1,?2,?3,1)",
                params![Uuid::new_v4().to_string(), provider, label(&name)?],
            )?;
        }
        Change::RenameProfile { id, name } => {
            require(db.execute(
                "UPDATE profiles SET name=?2 WHERE id=?1 AND provider='codex'",
                params![id, label(&name)?],
            )?)?;
        }
        Change::Pool { profile, enabled } => {
            require(db.execute(
                "UPDATE profiles SET enabled=?2 WHERE id=?1 AND provider='codex'",
                params![profile, enabled],
            )?)?;
        }
        Change::Access {
            project,
            restricted,
            allowed,
        } => {
            require(db.execute(
                "UPDATE projects SET restricted=?2 WHERE id=?1",
                params![project, restricted],
            )?)?;
            db.execute("DELETE FROM access WHERE project=?1", [&project])?;
            if restricted {
                for id in allowed {
                    if !db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM profiles WHERE id=?1 AND provider='codex')",
                        [&id],
                        |r| r.get::<_, bool>(0),
                    )? {
                        return Err(Failure("Профиль недоступен."));
                    }
                    db.execute(
                        "INSERT INTO access(project,profile) VALUES (?1,?2)",
                        params![project, id],
                    )?;
                }
            }
            let pin: Option<String> =
                db.query_row("SELECT pinned FROM projects WHERE id=?1", [&project], |r| {
                    r.get(0)
                })?;
            if let Some(id) = pin {
                if !permitted(db, &project, &id, false)? {
                    db.execute("UPDATE projects SET pinned=NULL WHERE id=?1", [project])?;
                }
            }
        }
        Change::Pin { project, profile } => {
            if let Some(id) = &profile {
                if !permitted(db, &project, id, true)? {
                    return Err(Failure("Профиль выключен или закрыт для этого проекта."));
                }
            }
            require(db.execute(
                "UPDATE projects SET pinned=?2 WHERE id=?1",
                params![project, profile],
            )?)?;
        }
        Change::Subscription { profile, event } => {
            if let Some(value) = &event {
                value.validate()?;
            }
            require(db.execute(
                "UPDATE profiles SET event_kind=?2,event_date=?3 WHERE id=?1 AND provider='codex'",
                params![
                    profile,
                    event.as_ref().map(|e| &e.kind),
                    event.as_ref().map(|e| &e.date)
                ],
            )?)?;
        }
        Change::Import => crate::transfer::copy_records(db)?,
    }
    Ok(())
}

impl Store {
    pub(crate) fn open(&self) -> Result<Connection> {
        let mut db = Connection::open(&self.file)?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=4000;",
        )?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        match tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? {
            v @ 0..=1 => {
                if v == 0 {
                    tx.execute_batch(include_str!("../migrations/001_workspace.sql"))?;
                }
                tx.execute_batch(include_str!("../migrations/002_chat.sql"))?;
            }
            2 => (),
            _ => {
                return Err(Failure(
                    "Версия базы не поддерживается. Проверьте версию Пульта.",
                ))
            }
        };
        tx.commit()?;
        Ok(db)
    }

    pub fn workspace(&self) -> Result<Snapshot> {
        let mut db = self.open()?;
        let tx = db.transaction()?;
        self.snapshot(&tx)
    }

    pub fn apply(&self, revision: i64, change: Change) -> Result<Snapshot> {
        let mut db = self.open()?;
        if matches!(change, Change::Import) {
            crate::transfer::snapshot(&self.source, &mut db)?;
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.query_row("SELECT revision FROM workspace WHERE id=1", [], |r| {
            r.get::<_, i64>(0)
        })? != revision
        {
            return Err(Failure("Данные изменились в другом окне. Обновите список."));
        }
        edit(&tx, change)?;
        tx.execute("UPDATE workspace SET revision=revision+1 WHERE id=1", [])?;
        let result = self.snapshot(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    pub(crate) fn snapshot(&self, db: &Connection) -> Result<Snapshot> {
        let (revision, imported) = db.query_row(
            "SELECT revision,imported FROM workspace WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let profiles=db.prepare("SELECT id,provider,name,enabled,event_kind,event_date FROM profiles WHERE provider='codex' ORDER BY rowid")?
            .query_map([],|r| Ok(Profile{id:r.get(0)?,provider:r.get(1)?,name:r.get(2)?,enabled:r.get(3)?,event_kind:r.get(4)?,event_date:r.get(5)?}))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut projects=db.prepare("SELECT id,name,note,restricted,pinned,(SELECT COUNT(*) FROM turns WHERE project=p.id) FROM projects p ORDER BY rowid")?
            .query_map([],|r| Ok(Project{id:r.get(0)?,name:r.get(1)?,note:r.get(2)?,restricted:r.get(3)?,pinned:r.get(4)?,allowed:vec![],turns:r.get(5)?}))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut access =
            db.prepare("SELECT profile FROM access WHERE project=?1 AND profile IN (SELECT id FROM profiles WHERE provider='codex') ORDER BY profile")?;
        for p in &mut projects {
            p.allowed = access
                .query_map([&p.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }
        Ok(Snapshot {
            revision,
            imported,
            source_available: self.source.is_file(),
            profiles,
            projects,
        })
    }

    pub fn history(&self, project: &str) -> Result<Vec<Turn>> {
        let db = self.open()?;
        let turns=db.prepare("SELECT id,profile,text,context,answer,state,error,created FROM turns WHERE project=?1 ORDER BY id")?
            .query_map([project], |r|Ok(Turn{id:r.get(0)?,profile:r.get(1)?,text:r.get(2)?,context:r.get(3)?,answer:r.get(4)?,state:r.get(5)?,error:r.get(6)?,created:r.get(7)?}))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(turns)
    }
}
