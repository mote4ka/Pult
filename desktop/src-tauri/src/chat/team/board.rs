//! Only approved, isolated proposals live here. They are never imported from a
//! backup. The original turn owns the row, so deleting history removes its code.
use super::*;
use crate::providers::now;
use rusqlite::Connection;

pub(crate) const CREATE: &str = "CREATE TABLE IF NOT EXISTS team_proposals (
    token TEXT PRIMARY KEY NOT NULL,
    chat TEXT NOT NULL UNIQUE,
    turn_id INTEGER NOT NULL UNIQUE REFERENCES turns(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL,
    payload TEXT NOT NULL
);";
const LIFETIME: i64 = 12 * 3600;
const LIMIT: Failure = Failure("Too many pending changes. Review an earlier proposal first.");

#[derive(Serialize, Deserialize)]
pub(crate) struct Saved {
    pub(super) leader: Request, // isolated() strips the prompt, attachments and context
    pub(super) members: Vec<Target>,
    pub(super) mode: WorkMode,
    pub(super) result: Outcome,
    #[serde(skip_serializing)]
    stamp: String,
    #[serde(skip_serializing)]
    origin: Option<String>,
    #[serde(skip_serializing)]
    turn: i64,
    #[serde(skip_serializing)]
    bodies: Vec<(Option<String>, String)>,
}

pub(super) fn prune(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM team_proposals WHERE expires<=?1", [now()])?;
    Ok(())
}

pub(super) fn available(db: &Connection, chat: &str) -> Result<()> {
    prune(db)?;
    if db
        .prepare("SELECT 1 FROM team_proposals WHERE chat=?1")?
        .exists([chat])?
    {
        return Err(Failure("Review pending changes before sending."));
    }
    if db.query_row("SELECT count(*) FROM team_proposals", [], |r| {
        r.get::<_, usize>(0)
    })? >= 12
    {
        return Err(LIMIT);
    }
    Ok(())
}

pub(super) fn save(store: &Store, job: Job, result: &mut Outcome) -> Result<()> {
    let turn = job.turn.ok_or(INVALID)?;
    let token = uuid::Uuid::new_v4().to_string();
    let mut db = store.open()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    available(&tx, &job.leader.chat)?;
    let expires = now() + LIFETIME;
    result.expires = Some(expires);
    result.token = Some(token.clone());
    let bodies = result
        .edits
        .iter()
        .map(|e| (&e.before, &e.body))
        .collect::<Vec<_>>();
    let payload = json!({"leader":job.leader,"members":job.members,"mode":job.mode,"result":result,
        "stamp":job.stamp,"origin":job.origin,"turn":turn,"bodies":bodies})
    .to_string();
    if payload.len() > 16 * 1024 * 1024 {
        return Err(LIMIT);
    }
    tx.execute(
        "INSERT INTO team_proposals VALUES(?1,?2,?3,?4,?5)",
        params![token, job.leader.chat, turn, expires, payload],
    )?;
    tx.commit()?;
    Ok(())
}

pub(super) fn lookup(db: &Connection, chat: &str) -> Result<Option<String>> {
    prune(db)?;
    Ok(db
        .query_row(
            "SELECT token FROM team_proposals WHERE chat=?1",
            [chat],
            |r| r.get(0),
        )
        .optional()?)
}

pub(super) fn load(store: &Store, token: &str) -> Result<Saved> {
    let db = store.open()?;
    let (payload, turn, chat, operation, profile, identity, project): (
        String,
        i64,
        String,
        String,
        String,
        String,
        String,
    ) = db
        .query_row(
            "SELECT p.payload,t.id,t.chat,o.id,t.profile,t.identity,t.project
        FROM team_proposals p JOIN turns t ON p.turn_id=t.id AND p.chat=t.chat
        JOIN operations o ON o.turn_id=t.id WHERE p.token=?1 AND p.expires>?2 AND t.state='done'",
            params![token, now()],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()?
        .ok_or(INVALID)?;
    let mut saved: Saved = serde_json::from_str(&payload).map_err(|_| INVALID)?;
    let r = &saved.leader;
    let valid = |slot: usize| (1..=saved.members.len()).contains(&slot);
    let result = &mut saved.result;
    if r.operation != operation
        || r.chat != chat
        || r.profile != profile
        || r.identity != identity
        || r.project != project
        || turn != saved.turn
        || saved.mode == WorkMode::Shared
        || saved.origin.is_none()
        || !(1..=3).contains(&saved.members.len())
        || !result.approved
        || !result.report.is_empty()
        || result.token.as_deref() != Some(token)
        || !result.conflicts.is_empty()
        || result.edits.is_empty()
        || result.edits.len() != saved.bodies.len()
        || !result
            .tasks
            .iter()
            .chain(result.previous.iter().flat_map(|x| &x.tasks))
            .all(|t| valid(t.slot))
        || !result.edits.iter().all(|e| valid(e.slot))
        || !r.attachments.is_empty()
        || !r.context.is_empty()
        || r.helper.is_some()
    {
        return Err(INVALID);
    }
    for (e, (before, body)) in result
        .edits
        .iter_mut()
        .zip(std::mem::take(&mut saved.bodies))
    {
        e.before = before;
        e.body = body;
    }
    Ok(saved)
}

impl Saved {
    // Preserve original slot numbers for presentation. Only accounts that
    // participated in the proposal are needed for further access checks.
    pub(super) fn job(self) -> Job {
        let slots: BTreeSet<_> = self
            .result
            .tasks
            .iter()
            .chain(self.result.previous.iter().flat_map(|x| &x.tasks))
            .map(|t| t.slot)
            .collect();
        Job {
            mode: self.mode,
            turn: Some(self.turn),
            leader: self.leader,
            members: slots
                .into_iter()
                .map(|slot| self.members[slot - 1].clone())
                .collect(),
            stamp: self.stamp,
            origin: self.origin,
            edits: self.result.edits,
        }
    }
}

pub(super) fn record(
    store: &Store,
    token: &str,
    checks: &[review::Report],
    stamp: &str,
) -> Result<()> {
    let db = store.open()?;
    if db.execute("UPDATE team_proposals SET payload=json_set(payload,'$.result.checks',json(?1),'$.stamp',?2)
        WHERE token=?3 AND expires>?4",params![json!(checks).to_string(),stamp,token,now()])?!=1 {return Err(INVALID)}
    Ok(())
}

pub(super) fn remove(store: &Store, token: &str) -> Result<()> {
    store
        .open()?
        .execute("DELETE FROM team_proposals WHERE token=?1", [token])?;
    Ok(())
}
