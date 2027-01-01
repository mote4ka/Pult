use crate::domain::{
    label, Change, ChatFolder, Conversation, Failure, FolderLink, Profile, Project, Recipient,
    Result, Snapshot, Task, Turn,
};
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
        "SELECT EXISTS(SELECT 1 FROM projects p JOIN profiles f ON f.id=?2 WHERE p.id=?1 AND f.provider='codex' AND f.name<>''
         AND (f.enabled=1 OR ?3=0) AND (p.restricted=0 OR EXISTS(
             SELECT 1 FROM access WHERE project=p.id AND profile=f.id)))",
        params![project, profile, check_pool],
        |r| r.get(0),
    )?)
}

fn unique_name(db: &Connection, change: &Change) -> Result<()> {
    let (query, name, id) = match change {
        Change::NewGroup { project, name, .. } => (
            "SELECT name FROM chat_folders WHERE project=?1", name, project.as_str()
        ),
        Change::RenameGroup { id, name } => (
            "SELECT name FROM chat_folders WHERE id<>?1 AND project=(SELECT project FROM chat_folders WHERE id=?1)", name, id.as_str()
        ),
        Change::CreateProject { name } | Change::CreateLinkedProject { name, .. } | Change::RenameProject { name, .. } => (
            "SELECT name FROM projects WHERE id<>?1",
            name,
            if let Change::RenameProject { id, .. } = change {
                id.as_str()
            } else {
                ""
            },
        ),
        Change::CreateProfile { name, .. } | Change::RestoreSystemProfile { name } | Change::RenameProfile { name, .. } => (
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

pub(crate) fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn create_chat(db: &Connection, project: &str, id: &str) -> Result<()> {
    require(db.execute(
        "INSERT INTO chats(id,project,updated,model,effort)
        SELECT ?1,?2,?3,last_model,last_effort FROM workspace WHERE id=1",
        params![id, project, now_millis()],
    )?)
}

pub(crate) fn current_settings(db: &Connection, revision: i64) -> Result<bool> {
    Ok(db.query_row(
        "SELECT ?1 BETWEEN edited AND revision FROM workspace WHERE id=1",
        [revision],
        |row| row.get(0),
    )?)
}

pub(crate) fn reset_project_sessions(db: &Connection, project: &str) -> Result<()> {
    db.execute(
        "DELETE FROM chat_sessions WHERE chat IN (SELECT id FROM chats WHERE project=?1)",
        [project],
    )?;
    db.execute(
        "UPDATE chats SET modified=(SELECT revision+1 FROM workspace) WHERE project=?1",
        [project],
    )?;
    require(db.execute(
        "UPDATE projects SET policy=(SELECT revision+1 FROM workspace) WHERE id=?1",
        [project],
    )?)
}

fn move_chat(db: &Connection, id: &str, group: Option<String>) -> Result<()> {
    db.execute("DELETE FROM chat_locations WHERE chat=?1", [id])?;
    if let Some(folder) = group {
        require(db.execute(
            "INSERT INTO chat_locations(chat,folder)
            SELECT c.id,g.id FROM chats c JOIN chat_folders g ON g.project=c.project
            WHERE c.id=?1 AND g.id=?2 AND c.archived=0",
            params![id, folder],
        )?)?;
    }
    Ok(())
}

fn create_project(db: &Connection, name: &str) -> Result<String> {
    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO projects(id,name) VALUES (?1,?2)",
        params![id, label(name)?],
    )?;
    create_chat(db, &id, &id)?;
    Ok(id)
}

// Existing schemas include non-cascading turn references from earlier imports.
fn delete_chat(db: &Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM chat_sessions WHERE chat=?1", [id])?;
    db.execute(
        "DELETE FROM archived_sessions WHERE seen IN (SELECT id FROM turns WHERE chat=?1)",
        [id],
    )?;
    db.execute(
        "DELETE FROM operations WHERE turn_id IN (SELECT id FROM turns WHERE chat=?1)",
        [id],
    )?;
    db.execute("DELETE FROM turns WHERE chat=?1", [id])?;
    require(db.execute("DELETE FROM chats WHERE id=?1", [id])?)
}

fn delete_project(db: &Connection, id: &str) -> Result<()> {
    let chats = db
        .prepare("SELECT id FROM chats WHERE project=?1")?
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for chat in chats {
        delete_chat(db, &chat)?;
    }
    db.execute("DELETE FROM access WHERE project=?1", [id])?;
    require(db.execute("DELETE FROM projects WHERE id=?1", [id])?)?;
    if !db.prepare("SELECT 1 FROM projects")?.exists([])? {
        create_project(db, crate::language::starter_project())?;
    }
    Ok(())
}

pub(crate) fn linked_roots(db: &Connection, project: &str) -> Result<Vec<FolderLink>> {
    let mut statement = db.prepare(
        "SELECT root,fingerprint,1 AS slot FROM project_files WHERE project=?1
         UNION ALL SELECT root,fingerprint,slot FROM project_extra_roots WHERE project=?1 ORDER BY slot",
    )?;
    let rows = statement.query_map([project], |r| {
        Ok(FolderLink {
            path: r.get(0)?,
            fingerprint: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn save_roots(
    db: &Connection,
    project: &str,
    roots: &[FolderLink],
    keep_rules: bool,
) -> Result<()> {
    let primary = roots.first().ok_or(Failure("Выберите папку проекта."))?;
    if keep_rules {
        // Adding or detaching individual roots keeps the project's own policy.
        require(db.execute(
            "UPDATE project_files SET root=?2,fingerprint=?3 WHERE project=?1",
            params![project, primary.path, primary.fingerprint],
        )?)?;
        db.execute(
            "DELETE FROM project_extra_roots WHERE project=?1",
            [project],
        )?;
    } else {
        db.execute(
            "INSERT OR REPLACE INTO project_files VALUES(?1,?2,?3)",
            params![project, primary.path, primary.fingerprint],
        )?;
    }
    for (index, link) in roots.iter().enumerate().skip(1) {
        db.execute(
            "INSERT INTO project_extra_roots(project,slot,root,fingerprint) VALUES(?1,?2,?3,?4)",
            params![project, index + 1, link.path, link.fingerprint],
        )?;
    }
    Ok(())
}

// Retain the foreign key for historical turns under an unreachable ID. Re-adding
// the system CLI must not make it the recipient of its old conversations.
fn delete_profile(db: &Connection, id: &str) -> Result<()> {
    // Deleting either side would leave an approved proposal impossible to reopen.
    if db.prepare(
        "SELECT 1 FROM team_proposals WHERE expires > unixepoch() AND
         (json_extract(payload,'$.leader.profile')=?1 OR EXISTS(
             SELECT 1 FROM json_each(payload,'$.members') WHERE json_extract(value,'$.profile')=?1))",
    )?.exists([id])? {
        return Err(Failure(
            "Review or discard pending team changes for this profile before removing it.",
        ));
    }
    require(db.execute(
        "UPDATE profiles SET enabled=0 WHERE id=?1 AND provider='codex' AND name<>''",
        [id],
    )?)?;
    db.execute("UPDATE projects SET pinned=NULL WHERE pinned=?1", [id])?;
    for table in [
        "access",
        "context_blocks",
        "chat_sessions",
        "archived_sessions",
        "profile_logins",
        "profile_proxies",
    ] {
        db.execute(&format!("DELETE FROM {table} WHERE profile=?1"), [id])?;
    }
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM turns WHERE profile=?1)",
        [id],
        |row| row.get::<_, bool>(0),
    )? {
        let archived = format!("removed:{}", Uuid::new_v4());
        db.execute(
            "INSERT INTO profiles(id,provider,name,enabled) VALUES (?1,'codex','',0)",
            [&archived],
        )?;
        db.execute(
            "UPDATE turns SET profile=?1 WHERE profile=?2",
            params![archived, id],
        )?;
    }
    require(db.execute("DELETE FROM profiles WHERE id=?1", [id])?)
}

fn edit(db: &Connection, change: Change) -> Result<()> {
    unique_name(db, &change)?;
    match change {
        Change::CreateProject { name } => { create_project(db, &name)?; }
        Change::CreateLinkedProject { name, roots } => {
            let id = create_project(db, &name)?;
            save_roots(db, &id, &roots, false)?;
        }
        Change::DeleteChat { id } => delete_chat(db,&id)?,
        Change::DeleteProject { id } => delete_project(db,&id)?,
        Change::NewGroup { project, name, chat } => {
            let folder = Uuid::new_v4().to_string();
            db.execute("INSERT INTO chat_folders VALUES(?1,?2,?3)",params![folder,project,label(&name)?])?;
            if let Some(id) = chat {
                move_chat(db, &id, Some(folder))?;
            }
        }
        Change::RenameGroup { id, name } => require(db.execute("UPDATE chat_folders SET name=?2 WHERE id=?1",params![id,label(&name)?])?)?,
        Change::RemoveGroup { id } => require(db.execute("DELETE FROM chat_folders WHERE id=?1",[id])?)?,
        Change::MoveChat { id, group } => move_chat(db,&id,group)?,
        Change::LinkFiles { project, roots, keep_rules } => {
            save_roots(db, &project, &roots, keep_rules)?;
            reset_project_sessions(db, &project)?;
        }
        Change::UnlinkFiles { project } => {
            require(db.execute("DELETE FROM project_files WHERE project=?1",[&project])?)?;
            reset_project_sessions(db, &project)?;
        }
        Change::CreateChat { project, group } => {
            let id = Uuid::new_v4().to_string();
            create_chat(db, &project, &id)?;
            move_chat(db,&id,group)?;
        }
        // Reopening an unused composer inherits the latest model, just like a new chat.
        // Recheck emptiness in the same transaction in case a turn has started elsewhere.
        Change::ReuseChat {id, project, group} => require(db.execute(
            "UPDATE chats SET updated=?3, (model,effort)=(SELECT last_model,last_effort FROM workspace WHERE id=1),
                modified=(SELECT revision+1 FROM workspace)
             WHERE id=?1 AND project=?2 AND (SELECT folder FROM chat_locations WHERE chat=?1) IS ?4 AND title='' AND pinned=0 AND archived=0
               AND goal='' AND decisions='' AND next_step=''
               AND NOT EXISTS (SELECT 1 FROM turns WHERE chat=?1)
               AND NOT EXISTS (SELECT 1 FROM chat_sessions WHERE chat=?1)",
            params![id, project, now_millis(), group],
        )?)?,
        Change::RenameChat { id, name } => require(db.execute(
            "UPDATE chats SET title=?2 WHERE id=?1",
            params![id, label(&name)?],
        )?)?,
        Change::PinChat { id, pinned } => require(db.execute(
            "UPDATE chats SET pinned=?2 WHERE id=?1 AND archived=0",
            params![id, pinned],
        )?)?,
        Change::ArchiveChat { id, archived } => require(db.execute(
            "UPDATE chats SET archived=?2,pinned=0 WHERE id=?1",
            params![id, archived],
        )?)?,
        Change::SetModel { id, model, effort } => {
            if model.is_empty()
                || model.len() > 200
                || model.chars().any(char::is_control)
                || effort.as_ref().is_some_and(|s| {
                    s.is_empty() || s.len() > 32 || s.chars().any(char::is_control)
                })
            {
                return Err(Failure("Проверьте модель и уровень рассуждения."));
            }
            require(db.execute(
                "UPDATE chats SET model=?2,effort=?3 WHERE id=?1 AND archived=0",
                params![id, model, effort],
            )?)?;
            db.execute(
                "UPDATE workspace SET last_model=?1,last_effort=?2 WHERE id=1",
                params![model, effort],
            )?;
        }
        Change::RenameProject { id, name } => {
            require(db.execute(
                "UPDATE projects SET name=?2 WHERE id=?1",
                params![id, label(&name)?],
            )?)?;
        }
        Change::TaskCard { id, task } => {
            if [&task.goal, &task.decisions, &task.next].iter().any(|v| v.encode_utf16().count() > 4000) {
                return Err(Failure("Каждое поле карточки ограничено 4 000 знаками."));
            }
            require(db.execute("UPDATE chats SET goal=?2,decisions=?3,next_step=?4,
              task_revision=(SELECT revision+1 FROM workspace) WHERE id=?1 AND archived=0",
              params![id,task.goal,task.decisions,task.next])?)?;
        }
        Change::LinkRepository {project,folder,folder_id} => require(db.execute(
            "UPDATE projects SET folder=?2,folder_id=?3,policy=(SELECT revision+1 FROM workspace) WHERE id=?1",
            params![project,folder,folder_id])?)?,
        Change::UnlinkRepository {project} => require(db.execute(
            "UPDATE projects SET folder=NULL,folder_id=NULL,policy=(SELECT revision+1 FROM workspace) WHERE id=?1",
            [project])?)?,
        Change::Note { project, text } => {
            if text.encode_utf16().count() > 12000 {
                return Err(Failure("Заметка ограничена 12 000 знаками."));
            }
            require(db.execute(
                "UPDATE projects SET note=?2,policy=(SELECT revision+1 FROM workspace) WHERE id=?1",
                params![project, text],
            )?)?;
        }
        Change::SetProxy { profile, proxy } => crate::proxy::save(db, &profile, proxy)?,
        Change::CreateProfile { provider, name, proxy } => {
            if provider != "codex" {
                return Err(Failure("Неизвестный сервис."));
            }
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO profiles(id,provider,name,enabled) VALUES (?1,?2,?3,1)",
                params![id, provider, label(&name)?],
            )?;
            if proxy.is_some() {
                crate::proxy::save(db, &id, proxy)?;
            }
        }
        Change::DeleteProfile { id } => delete_profile(db,&id)?,
        Change::RestoreSystemProfile { name } => {
            require(db.execute("INSERT OR IGNORE INTO profiles(id,provider,name,enabled) VALUES('codex','codex',?1,1)",[label(&name)?])?)?;
            // Only reconnecting the system profile reuses a previous recipient ID.
            db.execute("UPDATE projects SET policy=(SELECT revision+1 FROM workspace)", [])?;
        }
        Change::RenameProfile { id, name } => {
            require(db.execute(
                "UPDATE profiles SET name=?2 WHERE id=?1 AND provider='codex' AND name<>''",
                params![id, label(&name)?],
            )?)?;
        }
        Change::Pool { profile, enabled } => {
            require(db.execute(
                "UPDATE profiles SET enabled=?2 WHERE id=?1 AND provider='codex' AND name<>''",
                params![profile, enabled],
            )?)?;
            db.execute(
                "UPDATE projects SET policy=(SELECT revision+1 FROM workspace)",
                [],
            )?;
        }
        Change::Access {
            project,
            restricted,
            allowed, blocked,
        } => {
            db.execute("DELETE FROM context_blocks WHERE project=?1", [&project])?;
            for id in blocked {
                db.execute("INSERT INTO context_blocks(project,profile) VALUES(?1,?2)",params![project,id])?;
            }
            require(db.execute(
                "UPDATE projects SET restricted=?2, policy=(SELECT revision+1 FROM workspace) WHERE id=?1",
                params![project, restricted],
            )?)?;
            db.execute("DELETE FROM access WHERE project=?1", [&project])?;
            if restricted {
                for id in allowed {
                    if !db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM profiles WHERE id=?1 AND provider='codex' AND name<>'')",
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
                "UPDATE profiles SET event_kind=?2,event_date=?3 WHERE id=?1 AND provider='codex' AND name<>''",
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
            "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=4000; PRAGMA secure_delete=ON;",
        )?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version = tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?;
        match version {
            v @ 0..=1 => {
                if v == 0 {
                    tx.execute_batch(include_str!("../migrations/001_workspace.sql"))?;
                    tx.execute(
                        "UPDATE projects SET name=?1 WHERE id='first'",
                        [crate::language::starter_project()],
                    )?;
                }
                tx.execute_batch(include_str!("../migrations/002_chat.sql"))?;
            }
            2..=9 => (),
            _ => {
                return Err(Failure(
                    "Версия базы не поддерживается. Проверьте версию Pult.",
                ))
            }
        };
        if version < 3 {
            tx.execute_batch(include_str!("../migrations/003_conversations.sql"))?;
        }
        if version < 4 {
            tx.execute_batch(include_str!("../migrations/004_background.sql"))?;
        }
        if version < 5 {
            tx.execute_batch(include_str!("../migrations/005_context.sql"))?;
        }
        if version < 6 {
            tx.execute_batch(include_str!("../migrations/006_folders.sql"))?;
        }
        if version < 7 {
            tx.execute_batch(include_str!("../migrations/007_attachments.sql"))?;
        }
        if version < 8 {
            tx.execute_batch(include_str!("../migrations/008_context_info.sql"))?;
        }
        if version < 9 {
            tx.execute_batch(include_str!("../migrations/009_agent_permissions.sql"))?;
        }
        tx.execute_batch(include_str!("../migrations/009_extra_roots.sql"))?;
        tx.execute_batch(include_str!("../migrations/profile_proxies.sql"))?;
        tx.execute_batch(crate::local_data::CREATE_DOCUMENTS)?;
        tx.execute_batch(crate::memory::CREATE)?;
        tx.execute_batch(crate::agent_images::CREATE)?;
        tx.execute_batch(crate::chat::team::CREATE)?;
        tx.execute_batch(crate::chat::antigravity::CREATE)?;
        tx.commit()?;
        Ok(db)
    }

    pub fn workspace(&self) -> Result<Snapshot> {
        let mut db = self.open()?;
        let tx = db.transaction()?;
        self.snapshot(&tx)
    }

    pub fn apply(&self, revision: i64, change: Change) -> Result<Snapshot> {
        // Keep backups/restores exclusive, but let other profiles continue their turns.
        // Take both locks before SQLite, in the same order as login and send.
        let _removal = match &change {
            Change::DeleteProfile { id } => {
                let activity = self.activity(false)?;
                let profile = crate::chat::queue::profile_guard(self, id, true).map_err(|_| {
                    Failure("Wait for this profile's checks, sign-in or tasks to finish before removing it.")
                })?;
                Some((activity, profile))
            }
            _ => None,
        };
        let mut db = self.open()?;
        if matches!(change, Change::Import) {
            crate::transfer::snapshot(&self.source, &mut db)?;
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !current_settings(&tx, revision)? {
            return Err(Failure("Данные изменились в другом окне. Обновите список."));
        }
        edit(&tx, change)?;
        tx.execute(
            "UPDATE workspace SET revision=revision+1,edited=revision+1 WHERE id=1",
            [],
        )?;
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
        let profiles=db.prepare("SELECT id,provider,name,enabled,event_kind,event_date FROM profiles WHERE provider='codex' AND name<>'' ORDER BY rowid")?
            .query_map([],|r| Ok(Profile{id:r.get(0)?,provider:r.get(1)?,name:r.get(2)?,enabled:r.get(3)?,event_kind:r.get(4)?,event_date:r.get(5)?}))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut projects=db.prepare("SELECT id,name,note,restricted,pinned,folder,policy,(SELECT root FROM project_files WHERE project=p.id) AS files,(SELECT COUNT(*) FROM turns WHERE project=p.id) FROM projects p ORDER BY rowid")?
            .query_map([],|r| Ok(Project{id:r.get(0)?,name:r.get(1)?,note:r.get(2)?,restricted:r.get(3)?,pinned:r.get(4)?,allowed:vec![],folder:r.get(5)?,policy:r.get(6)?,blocked:vec![],files:r.get(7)?,roots:vec![],groups:vec![],turns:r.get(8)?}))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut access =
            db.prepare("SELECT profile FROM access WHERE project=?1 AND profile IN (SELECT id FROM profiles WHERE provider='codex' AND name<>'') ORDER BY profile")?;
        let mut blocks =
            db.prepare("SELECT profile FROM context_blocks WHERE project=?1 ORDER BY profile")?;
        let mut groups =
            db.prepare("SELECT id,name FROM chat_folders WHERE project=?1 ORDER BY rowid")?;
        for p in &mut projects {
            if p.files.is_some() {
                p.roots = linked_roots(db, &p.id)?
                    .into_iter()
                    .map(|link| link.path)
                    .collect();
            }
            p.groups = groups
                .query_map([&p.id], |r| {
                    Ok(ChatFolder {
                        id: r.get(0)?,
                        name: r.get(1)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            p.blocked = blocks
                .query_map([&p.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            p.allowed = access
                .query_map([&p.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }
        let chats = db
            .prepare(
                "SELECT c.id, c.project, c.title, c.pinned, c.archived, c.model, c.effort, c.goal, c.decisions, c.next_step,
                (SELECT folder FROM chat_locations WHERE chat=c.id) AS group_id,
                coalesce(t.state IN ('failed','stopped'),0) AS interrupted,
                login.profile AS recipient, login.identity AS login_id,
                (SELECT count(*) FROM turns WHERE chat=c.id) AS turns
             FROM chats c
             LEFT JOIN turns t ON t.id=(SELECT id FROM turns WHERE chat=c.id ORDER BY id DESC LIMIT 1)
             LEFT JOIN profile_logins login ON login.profile=t.profile AND login.identity=t.identity
             ORDER BY c.updated DESC, c.rowid DESC",
            )?
            .query_map([], |r| {
                Ok(Conversation {
                    recipient: match r.get("recipient")? {
                        Some(id) => Some(Recipient { id, identity: r.get("login_id")? }),
                        None => None,
                    },
                    interrupted: r.get("interrupted")?,
                    group:r.get("group_id")?,
                    task: Task{goal:r.get("goal")?, decisions:r.get("decisions")?, next:r.get("next_step")?},
                    id: r.get("id")?,
                    project: r.get("project")?,
                    title: r.get("title")?,
                    pinned: r.get("pinned")?,
                    archived: r.get("archived")?,
                    model: r.get("model")?,
                    effort: r.get("effort")?,
                    turns: r.get("turns")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Snapshot {
            pending_memories: db.query_row(
                "SELECT COALESCE((SELECT pending FROM personal_memory WHERE id=1),0)",
                [],
                |r| r.get(0),
            )?,
            permissions: crate::permissions::Settings::read(db)?,
            proxies: crate::proxy::list(db)?,
            // Different data directories can both contain the starter chat "first".
            custom_codex_home: crate::providers::Config::custom_history_dir().is_some(),
            draft_scope: crate::providers::digest(&format!("{:?}", self.file)),
            chats,
            revision,
            imported,
            source_available: self.source.is_file(),
            profiles,
            projects,
        })
    }

    pub fn history(&self, chat: &str) -> Result<Vec<Turn>> {
        let db = self.open()?;
        let mut context_info = crate::context_log::active(&db, chat)?;
        let turns = db
            .prepare(
                "SELECT t.id, t.profile, t.text, t.context, t.answer, t.state, t.error, t.created,
                    t.model, t.effort, d.elapsed, d.tokens, d.steps, a.previews, i.info AS timeline, s.identity AS cursor, login.identity AS delivered_to,
                    (SELECT json_group_array(json_array(ai.id, ai.delivery) ORDER BY ai.rowid)
                     FROM agent_images ai WHERE ai.turn=t.id AND ai.delivery IS NOT NULL) AS deliveries
             FROM turns t LEFT JOIN turn_details d ON d.turn=t.id LEFT JOIN turn_attachments a ON a.turn=t.id
             LEFT JOIN turn_context_info i ON i.turn=t.id LEFT JOIN chat_sessions s ON s.chat=t.chat AND s.profile=t.profile
                AND s.identity=t.identity AND s.seen=t.id
             LEFT JOIN profile_logins login ON login.profile=t.profile AND login.identity=t.identity AND t.state='done'
             WHERE t.chat=?1 ORDER BY t.id",
            )?
            .query_map([chat], |r| {
                Ok(Turn {
                    timeline: r.get::<_,Option<String>>("timeline")?.and_then(|v|serde_json::from_str(&v).ok()),
                    elapsed:r.get("elapsed")?,
                    tokens:r.get("tokens")?,
                    deliveries:serde_json::from_str(&r.get::<_,String>("deliveries")?).unwrap_or_default(),
                    steps:r.get::<_,Option<String>>("steps")?.and_then(|v|serde_json::from_str(&v).ok()).unwrap_or_default(),
                    attachments:r.get::<_,Option<String>>("previews")?.and_then(|v|serde_json::from_str(&v).ok()).unwrap_or_default(),
                    cursor: r.get("cursor")?,
                    delivered_to: r.get("delivered_to")?,
                    context_info: context_info.remove(&r.get::<_, i64>("id")?),
                    id: r.get("id")?,
                    profile: r.get("profile")?,
                    text: r.get("text")?,
                    context: r.get("context")?,
                    answer: r.get("answer")?,
                    state: r.get("state")?,
                    error: r.get("error")?,
                    created: r.get("created")?,
                    model: r.get("model")?,
                    effort: r.get("effort")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(turns)
    }
}
