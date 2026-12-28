//! Handoff usage and positions of confirmed follow-ups, without duplicating prompts or session keys.
use crate::{domain::Result, providers::digest};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub id: i64,
    pub shortened: bool,
}

// Only lengths and event positions are stored. The canonical question and
// previews remain readable by older versions and by the handoff code.
#[derive(Debug, Deserialize, Serialize)]
pub struct FollowUp {
    pub after: u32,
    pub length: usize,
    pub files: usize,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shared: Vec<Source>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) breakdown: Option<crate::analytics::Breakdown>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) helper_usage: Option<crate::providers::checks::HelperUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) team_usage: Vec<crate::analytics::WorkerUsage>,
    #[serde(default)]
    pub(crate) partial_leader: bool,
    #[serde(default)]
    pub follow_ups: Vec<FollowUp>,
    #[serde(default)]
    pub step_offset: usize,
}

impl FollowUp {
    pub fn record(&self, db: &Connection, turn: i64) -> Result<()> {
        // This runs inside the same transaction as the confirmed text.
        // An empty hash cannot provide a session cursor after interruption.
        db.execute(
            "INSERT INTO turn_context_info(turn,session_hash,info)
             VALUES(?1,'',json_object('shared',json_array(),'followUps',json_array(json(?2))))
             ON CONFLICT(turn) DO UPDATE SET info=json_insert(info,'$.followUps[#]',json(?2))",
            params![turn, serde_json::json!(self).to_string()],
        )?;
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Info {
    pub shared: Vec<Source>,
    pub window: Option<(i64, i64)>,
}

impl Info {
    pub fn observe(&mut self, usage: &serde_json::Value) {
        // The lifetime total is cumulative across turns. Only the last request
        // approximates the occupied window, including this request's output.
        if let (Some(used), Some(limit)) = (
            usage["last"]["totalTokens"].as_i64(),
            usage["modelContextWindow"].as_i64(),
        ) {
            if used > 0 && limit > 0 {
                self.window = Some((used, limit));
            }
        }
    }

    pub fn record(&self, db: &Connection, turn: i64, session: &str) -> Result<()> {
        // Even without usage or shared text, the session hash identifies this
        // exchange when selecting context for a later handoff.
        let json = serde_json::to_string(self)
            .map_err(|_| crate::domain::Failure("Не удалось сохранить данные контекста."))?;
        db.execute(
            "INSERT INTO turn_context_info(turn,session_hash,info) VALUES(?1,?2,?3)
             ON CONFLICT(turn) DO UPDATE SET session_hash=excluded.session_hash,
                info=json_patch(turn_context_info.info,excluded.info)",
            params![turn, digest(session), json],
        )?;
        Ok(())
    }
}

#[derive(Default, Serialize)]
pub struct SessionInfo {
    pub turns: Vec<i64>,
    pub shared: Vec<Source>,
    pub window: Option<(i64, i64)>,
}

pub fn active(db: &Connection, chat: &str) -> Result<HashMap<i64, SessionInfo>> {
    // Keep distinct logins under one profile separate. Only the matching
    // cursor receives the aggregate, and only its last turn supplies usage.
    let mut result = HashMap::<i64, SessionInfo>::new();
    let mut stmt = db.prepare(
        "SELECT t.id, i.info, i.session_hash, s.session, s.seen
         FROM turns t JOIN turn_context_info i ON i.turn=t.id
         JOIN chat_sessions s ON s.chat=t.chat AND s.profile=t.profile AND s.identity=t.identity
         WHERE t.chat=?1 AND t.state='done' AND t.id<=s.seen",
    )?;
    let mut rows = stmt.query([chat])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(2)? != digest(&row.get::<_, String>(3)?) {
            continue;
        }
        let seen = row.get::<_, i64>(4)?;
        let turn = row.get::<_, i64>(0)?;
        let active = result.entry(seen).or_default();
        active.turns.push(turn);
        if let Ok(info) = serde_json::from_str::<Info>(&row.get::<_, String>(1)?) {
            active.shared.extend(info.shared);
            if turn == seen {
                active.window = info.window;
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_up_metadata_survives_context_and_keeps_old_records_readable() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE turns(id INTEGER PRIMARY KEY)")
            .unwrap();
        db.execute("INSERT INTO turns VALUES(1)", []).unwrap();
        db.execute_batch(include_str!("../migrations/008_context_info.sql"))
            .unwrap();
        for after in [1, 4] {
            FollowUp {
                after,
                length: 3,
                files: 1,
            }
            .record(&db, 1)
            .unwrap();
        }
        let info = Info {
            shared: vec![],
            window: Some((20, 200)),
        };
        info.record(&db, 1, "session").unwrap();
        let data: String = db
            .query_row("SELECT info FROM turn_context_info", [], |row| row.get(0))
            .unwrap();
        let saved: Timeline = serde_json::from_str(&data).unwrap();
        assert_eq!(saved.follow_ups.len(), 2);
        assert_eq!(saved.follow_ups[1].after, 4);
        let current: Info = serde_json::from_str(&data).unwrap();
        assert_eq!(current.window, info.window);
    }

    #[test]
    fn tracks_only_current_session_and_last_request() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE turns(id INTEGER PRIMARY KEY,chat TEXT,profile TEXT,identity TEXT,state TEXT);
             CREATE TABLE chat_sessions(chat TEXT,profile TEXT,identity TEXT,session TEXT,seen INTEGER);
             INSERT INTO turns VALUES(2,'chat','p','A','done');
             INSERT INTO chat_sessions VALUES('chat','p','A','first',2);",
        ).unwrap();
        db.execute_batch(include_str!("../migrations/008_context_info.sql"))
            .unwrap();
        assert!(active(&db, "chat").unwrap().is_empty());
        let mut info = Info::default();
        info.observe(&serde_json::json!({"total":{"totalTokens":9999},"last":{"totalTokens":31},"modelContextWindow":100}));
        info.shared.push(Source {
            id: 1,
            shortened: true,
        });
        info.record(&db, 2, "first").unwrap();
        let rows = active(&db, "chat").unwrap();
        assert_eq!(rows[&2].window, Some((31, 100)));
        assert!(rows[&2].shared[0].shortened);
        db.execute_batch(
            "INSERT INTO turns VALUES(3,'chat','p','A','done');
             UPDATE chat_sessions SET seen=3;",
        )
        .unwrap();
        Info::default().record(&db, 3, "first").unwrap();
        let rows = active(&db, "chat").unwrap();
        assert!(!rows.contains_key(&2));
        let mut turns = rows[&3].turns.clone();
        turns.sort_unstable();
        assert_eq!(turns, vec![2, 3]);
        assert_eq!(rows[&3].window, None);
        assert_eq!(rows[&3].shared[0].id, 1);
        db.execute("UPDATE chat_sessions SET session='second'", [])
            .unwrap();
        assert!(active(&db, "chat").unwrap().is_empty());
        Info::default().record(&db, 3, "second").unwrap();
        let rows = active(&db, "chat").unwrap();
        assert_eq!(rows[&3].turns, vec![3]);
        assert!(rows[&3].shared.is_empty());
        db.execute("UPDATE chat_sessions SET session='first',identity='B'", [])
            .unwrap();
        assert!(active(&db, "chat").unwrap().is_empty());
    }
}
