//! Schedules belong to this installation. Restoring a chat backup does not
//! import any automatic instructions. Claim an occurrence before sending it.
use crate::{
    domain::{Failure, Result},
    storage::{permitted, Store},
};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

const INVALID: Failure =
    Failure("Schedule changed or unavailable. Check the chat, account and permissions.");

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Repeat {
    Once,
    Daily,
    Weekly,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    project: String,
    chat: String,
    profile: String,
    identity: String,
    model: String,
    effort: Option<String>,
    text: String,
    due: i64,
    repeat: Repeat,
    policy: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Schedule {
    id: String,
    version: String,
    input: Input,
    state: String,
    operation: Option<String>,
    last: Option<i64>,
    rights: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Create { input: Input, consent: bool },
    Pause { version: String },
    Resume { version: String },
    Delete { version: String },
    Claim { version: String, next: Option<i64> },
    Finish { version: String },
}

fn rights(store: &Store, input: &Input) -> Result<String> {
    let db = store.open()?;
    if !permitted(&db, &input.project, &input.profile, true)?
        || !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chats c JOIN projects p ON p.id=c.project
        WHERE c.id=?1 AND p.id=?2 AND p.policy=?3 AND c.archived=0
        AND (c.model IS NULL OR (c.model=?4 AND c.effort IS ?5))
        AND NOT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?6 AND identity<>?7))",
            params![
                input.chat,
                input.project,
                input.policy,
                input.model,
                input.effort,
                input.profile,
                input.identity
            ],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(INVALID);
    }
    Ok(crate::providers::digest(
        &serde_json::to_string(&crate::permissions::effective(&db, &input.project)?)
            .map_err(|_| INVALID)?,
    ))
}

fn apply(store: &Store, action: Action, now: i64) -> Result<Vec<Schedule>> {
    let _active = store.activity(false)?;
    let path = store.file.with_extension("schedules");
    if matches!(action, Action::List) && !path.exists() {
        return Ok(vec![]);
    }
    let claiming = matches!(&action, Action::Claim { .. });
    let mut db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
    )?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut rows = Vec::new();
    {
        let mut query = tx.prepare("SELECT payload FROM plans ORDER BY rowid")?;
        for entry in query.query_map([], |r| r.get::<_, String>(0))? {
            rows.push(serde_json::from_str::<Schedule>(&entry?).map_err(|_| INVALID)?);
        }
    }
    let id = || Uuid::new_v4().to_string();
    let row = match &action {
        Action::List => return Ok(rows),
        Action::Create { input, consent } => {
            if !consent
                || rows.len() >= 100
                || input.text.trim().is_empty()
                || input.text.encode_utf16().count() > 32000
                || input.identity.is_empty()
                || input.model.is_empty()
                || !(now..=now + 315_576_000_000).contains(&input.due)
            {
                return Err(INVALID);
            }
            rows.push(Schedule {
                id: id(),
                version: id(),
                input: input.clone(),
                rights: rights(store, input)?,
                state: "active".into(),
                operation: None,
                last: None,
            });
            rows.last_mut().ok_or(INVALID)?
        }
        Action::Pause { version }
        | Action::Resume { version }
        | Action::Delete { version }
        | Action::Claim { version, .. }
        | Action::Finish { version } => {
            let item = rows
                .iter_mut()
                .find(|r| r.version == *version)
                .ok_or(INVALID)?;
            match action {
                Action::Delete { .. } => {
                    let key = item.id.clone();
                    tx.execute("DELETE FROM plans WHERE id=?1", [&key])?;
                    tx.commit()?;
                    rows.retain(|p| p.id != key);
                    return Ok(rows);
                }
                Action::Pause { .. } if item.state == "active" => item.state = "paused".into(),
                Action::Resume { .. } if matches!(item.state.as_str(), "paused" | "failed") => {
                    if rights(store, &item.input)? != item.rights {
                        return Err(INVALID);
                    }
                    item.state = "active".into();
                }
                Action::Claim { next, .. } if item.state == "active" && item.input.due <= now => {
                    if rights(store, &item.input)? != item.rights {
                        return Err(INVALID);
                    }
                    match (&item.input.repeat, next) {
                        (Repeat::Once, None) => (),
                        (Repeat::Daily | Repeat::Weekly, Some(t))
                            if t > now && t <= now + 8 * 86_400_000 =>
                        {
                            item.input.due = t
                        }
                        _ => return Err(INVALID),
                    }
                    item.state = "running".into();
                    item.operation = Some(id());
                    item.last = Some(now);
                }
                Action::Finish { .. } if item.state == "running" => {
                    // Another Pult window may still own a foreground turn. Leave
                    // its reservation intact until the chat is actually idle.
                    let Ok(_chat) = crate::chat::queue::chat_guard(store, &item.input.chat) else {
                        return Ok(rows);
                    };
                    let task = (
                        item.input.chat.clone(),
                        item.operation.clone().ok_or(INVALID)?,
                    );
                    item.state = if !crate::completed_tasks(store, &item.input.project, &[task])? {
                        "failed"
                    } else if item.input.repeat == Repeat::Once {
                        "done"
                    } else {
                        "active"
                    }
                    .into();
                }
                _ => return Err(INVALID),
            }
            item.version = id();
            item
        }
    };
    tx.execute(
        "INSERT OR REPLACE INTO plans VALUES(?1,?2)",
        params![row.id, serde_json::to_string(row).map_err(|_| INVALID)?],
    )?;
    let scheduled = claiming.then(|| (row.input.project.clone(), row.version.clone()));
    tx.commit()?;
    if let Some((project, key)) = scheduled {
        crate::chat::telegram::signal(store, &project, "schedule", &key);
    }
    Ok(rows)
}

#[tauri::command]
pub(crate) async fn schedules(state: State<'_, Store>, action: Action) -> Result<Vec<Schedule>> {
    crate::worker(state, move |store| {
        apply(&store, action, crate::storage::now_millis())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_consented_current_occurrence_can_run_once() {
        let home = tempfile::tempdir().unwrap();
        let db = Store {
            file: home.path().join("test.sqlite"),
            source: home.path().join("unused"),
        };
        let snapshot = db.workspace().unwrap();
        let input = Input {
            project: "first".into(),
            chat: "first".into(),
            profile: "codex".into(),
            identity: "owner".into(),
            model: "test".into(),
            effort: None,
            text: "run tests".into(),
            due: 20,
            repeat: Repeat::Daily,
            policy: snapshot.projects[0].policy,
        };
        let run = |op, t| apply(&db, op, t);
        assert!(run(
            Action::Create {
                input: input.clone(),
                consent: false
            },
            10
        )
        .is_err());
        let plan = run(
            Action::Create {
                input,
                consent: true,
            },
            10,
        )
        .unwrap()
        .remove(0);
        let claim = |p: &Schedule| Action::Claim {
            version: p.version.clone(),
            next: Some(86_400_020),
        };
        assert!(run(claim(&plan), 15).is_err());
        let paused = run(
            Action::Pause {
                version: plan.version.clone(),
            },
            18,
        )
        .unwrap()
        .remove(0);
        assert!(run(claim(&paused), 21).is_err());
        let active = run(
            Action::Resume {
                version: paused.version,
            },
            22,
        )
        .unwrap()
        .remove(0);
        let pending = run(claim(&active), 23).unwrap().remove(0);
        assert!(run(claim(&active), 24).is_err());
        assert_eq!(pending.state, "running");
        assert!(pending.operation.is_some());
        let guard = crate::chat::queue::chat_guard(&db, "first").unwrap();
        let still_active = run(
            Action::Finish {
                version: pending.version.clone(),
            },
            24,
        )
        .unwrap();
        assert_eq!(still_active[0].state, "running");
        assert_eq!(still_active[0].version, pending.version);
        drop(guard);
        let failed = run(
            Action::Finish {
                version: pending.version,
            },
            25,
        )
        .unwrap()
        .remove(0);
        assert_eq!(failed.state, "failed");
        db.open()
            .unwrap()
            .execute("UPDATE profiles SET enabled=0 WHERE id='codex'", [])
            .unwrap();
        assert!(run(
            Action::Resume {
                version: failed.version.clone()
            },
            30
        )
        .is_err());
        assert!(run(
            Action::Delete {
                version: failed.version
            },
            31
        )
        .unwrap()
        .is_empty());
    }
}
