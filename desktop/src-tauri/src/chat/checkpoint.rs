//! A checkpoint updates only the placeholder created by Store::begin. It cannot
//! publish a session, acknowledge a queued message or overwrite a finished turn.
use super::*;
use crate::providers::Step;
use tokio::time::Instant;

pub(crate) struct Checkpoint {
    db: Store,
    id: i64,
    operation: String,
    started: std::time::Instant,
    next: Instant,
    dirty: bool,
    failed: bool,
}

impl Checkpoint {
    pub(super) fn new(db: Store, id: i64, operation: String, started: std::time::Instant) -> Self {
        Self {
            db,
            id,
            operation,
            started,
            next: Instant::now(),
            dirty: false,
            failed: false,
        }
    }

    pub(crate) fn image_target(&self) -> (Store, String) {
        (self.db.clone(), self.operation.clone())
    }

    pub(crate) fn changed(&mut self, event: &Event) {
        match event {
            Event::Action(action) => {
                if action.image.is_some()
                    || action.change.is_some()
                    || (matches!(action.kind.as_str(), "write" | "edit") && action.status == "done")
                {
                    self.next = Instant::now();
                }
            }
            Event::Text(_) | Event::Commentary(_) | Event::Answer | Event::Tokens(_) => (),
            _ => return,
        }
        self.dirty = true;
    }

    pub(crate) fn due(&self) -> Option<Instant> {
        self.dirty.then_some(self.next)
    }

    pub(crate) async fn save(progress: &mut Progress, stream: &Channel<Event>) {
        let Some(log) = progress.checkpoint.as_mut() else {
            return;
        };
        let (db, id, operation) = (log.db.clone(), log.id, log.operation.clone());
        let elapsed = log.started.elapsed().as_millis() as i64;
        let breakdown = progress.breakdown;
        let helper = progress.checks.as_ref().and_then(|d| d.usage.clone());
        let (answer, steps, tokens, offset) = (
            progress.partial.clone(),
            progress.steps.clone(),
            progress.tokens,
            progress.step_offset,
        );
        let saved = tauri::async_runtime::spawn_blocking(move || -> Result<()> {
            // Store::begin already migrated this database. Never recreate it if it disappeared.
            let mut connection = rusqlite::Connection::open_with_flags(
                &db.file, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
            )?;
            connection.busy_timeout(Duration::from_millis(250))?;
            connection.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
            let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let changed = tx.execute(
                "UPDATE turns SET answer=?2 WHERE id=?1 AND state='stopped' AND error='Запрос был прерван.'
                 AND EXISTS(SELECT 1 FROM operations WHERE turn_id=?1 AND id=?3)",
                params![id, answer, operation],
            )?;
            if changed == 1 {
                breakdown.record(&tx, id, tokens)?;
                details(&tx, id, elapsed, tokens, &steps, offset,helper.as_ref())?;
            }
            tx.commit()?;
            Ok(())
        })
        .await;
        let failed = !matches!(saved, Ok(Ok(())));
        if failed != log.failed {
            let _ = stream.send(Event::CheckpointFailed(failed));
        }
        log.failed = failed;
        log.dirty = failed;
        log.next = Instant::now() + Duration::from_secs(2);
    }
}

pub(super) fn details(
    tx: &rusqlite::Connection,
    id: i64,
    elapsed: i64,
    tokens: Option<i64>,
    steps: &[Step],
    offset: usize,
    helper: Option<&crate::providers::checks::HelperUsage>,
) -> Result<()> {
    if let Some(usage) = helper {
        usage.record(tx, id)?;
    }
    if offset > 0 {
        tx.execute(
            "UPDATE turn_context_info SET info=json_set(info,'$.stepOffset',?2)
             WHERE turn=?1 AND json_type(info,'$.followUps')='array'",
            params![id, offset],
        )?;
    }
    tx.execute(
        "INSERT INTO turn_details(turn,elapsed,tokens,steps) VALUES(?1,?2,?3,?4)
         ON CONFLICT(turn) DO UPDATE SET elapsed=excluded.elapsed,tokens=excluded.tokens,steps=excluded.steps",
        params![id,elapsed,tokens,serde_json::json!(steps).to_string()],
    )?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn image_fixture(db: &Store, operation: &str) -> Checkpoint {
    let mut r = super::tests::request();
    r.operation = operation.into();
    r.revision = db.workspace().unwrap().revision;
    let id = db.begin(&r).unwrap();
    Checkpoint::new(db.clone(), id, r.operation, std::time::Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn checkpoints_survive_reopen_and_never_resurrect_a_finished_turn() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let r = super::super::tests::request();
        let id = db.begin(&r).unwrap();
        let mut progress = Progress {
            checkpoint: Some(Checkpoint::new(
                db.clone(),
                id,
                r.operation,
                std::time::Instant::now(),
            )),
            ..Default::default()
        };
        let stream = Channel::new(|_| Ok(()));
        progress.record(&Event::Commentary("step".into()));
        progress.record(&Event::Tokens(19));
        progress.record(&Event::Text("part".into()));
        Checkpoint::save(&mut progress, &stream).await;
        let row = db.history("first").unwrap().pop().unwrap();
        assert_eq!(row.state, "stopped");
        assert_eq!(row.answer, "part");
        assert_eq!(row.steps, progress.steps);
        assert_eq!(row.tokens, Some(19));
        assert!(row.cursor.is_none());
        assert!(progress.checkpoint.as_ref().unwrap().due().is_none());
        progress.record(&Event::Text("ial".into()));
        Checkpoint::save(&mut progress, &stream).await;
        db.complete(
            id,
            &Ok(("finished".into(), "thread".into())),
            &progress,
            777,
        )
        .unwrap();
        Checkpoint::save(&mut progress, &stream).await;
        let row = db.history("first").unwrap().pop().unwrap();
        assert_eq!(row.state, "done");
        assert_eq!(row.answer, "finished");
        assert_eq!(row.elapsed, Some(777));
        assert_eq!(row.cursor.as_deref(), Some("A"));
    }
}
