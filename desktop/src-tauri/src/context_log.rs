//! Metadata for successful handoffs. Never store another copy of a prompt or a session key.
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
        if self.shared.is_empty() && self.window.is_none() {
            return Ok(());
        }
        let json = serde_json::to_string(self)
            .map_err(|_| crate::domain::Failure("Не удалось сохранить данные контекста."))?;
        db.execute(
            "INSERT INTO turn_context_info(turn,session_hash,info) VALUES(?1,?2,?3)",
            params![turn, digest(session), json],
        )?;
        Ok(())
    }
}

pub fn active(db: &Connection, chat: &str) -> Result<HashMap<i64, Info>> {
    // Keep distinct logins under one profile separate. Only the matching
    // cursor receives the aggregate, and only its last turn supplies usage.
    let mut result = HashMap::<i64, Info>::new();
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
        let latest = row.get::<_, i64>(0)? == seen;
        if let Ok(info) = serde_json::from_str::<Info>(&row.get::<_, String>(1)?) {
            if latest || !info.shared.is_empty() {
                let active = result.entry(seen).or_default();
                active.shared.extend(info.shared);
                if latest {
                    active.window = info.window;
                }
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let rows = active(&db, "chat").unwrap();
        assert!(!rows.contains_key(&2));
        assert_eq!(rows[&3].window, None);
        assert_eq!(rows[&3].shared[0].id, 1);
        db.execute("UPDATE chat_sessions SET session='second'", [])
            .unwrap();
        assert!(active(&db, "chat").unwrap().is_empty());
        db.execute("UPDATE chat_sessions SET session='first',identity='B'", [])
            .unwrap();
        assert!(active(&db, "chat").unwrap().is_empty());
    }
}
