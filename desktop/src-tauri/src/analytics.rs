use crate::{domain::Result, storage::Store};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageRow {
    project: String,
    chat: String,
    profile: String,
    requests: i64,
    timed: i64,
    elapsed: i64,
    measured: i64,
    tokens: i64,
}

impl Store {
    // Bounds are local calendar midnights converted to Unix milliseconds by the UI.
    // Count each recorded request once, even if it ended early or lacks metrics.
    pub(crate) fn usage_report(&self, start: i64, end: i64) -> Result<Vec<UsageRow>> {
        let db = self.open()?;
        let mut query = db.prepare(
            "SELECT t.project, t.chat, t.profile, COUNT(*),
                    COUNT(d.elapsed), COALESCE(SUM(d.elapsed), 0),
                    COUNT(d.tokens), COALESCE(SUM(d.tokens), 0)
             FROM turns t LEFT JOIN turn_details d ON d.turn=t.id
             WHERE t.created >= ?1 AND t.created < ?2 AND t.chat IS NOT NULL
             GROUP BY t.project, t.chat, t.profile",
        )?;
        let rows = query.query_map([start, end], |row| {
            Ok(UsageRow {
                project: row.get(0)?,
                chat: row.get(1)?,
                profile: row.get(2)?,
                requests: row.get(3)?,
                timed: row.get(4)?,
                elapsed: row.get(5)?,
                measured: row.get(6)?,
                tokens: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_groups_turns_without_exposing_text_or_counting_missing_metrics_as_zero() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("source.sqlite"),
        };
        store.open().unwrap().execute_batch(
            "INSERT INTO chats(id,project) VALUES('other','first');
             INSERT INTO profiles(id,name,provider,enabled) VALUES('plus','Plus','codex',1);
             INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat) VALUES
             (1,'first','codex','a','private','','','done','',9,'first'),
             (2,'first','codex','a','private','','','done','',10,'first'),
             (3,'first','codex','a','private','','','failed','',11,'first'),
             (4,'first','codex','a','private','','','stopped','',12,'first'),
             (5,'first','plus','b','private','','','done','',13,'first'),
             (6,'first','codex','a','private','','','done','',14,'other'),
             (7,'first','codex','a','private','','','done','',15,'other');
             INSERT INTO turn_details(turn,elapsed,tokens,steps) VALUES
             (2,1200,56,'[]'),(3,300,NULL,'[]'),(5,400,0,'[]');",
        ).unwrap();
        let rows = store.usage_report(10, 15).unwrap();
        assert_eq!(rows.len(), 3);
        let row = rows.iter().find(|r| r.requests == 3).unwrap();
        assert_eq!((row.timed, row.elapsed), (2, 1500));
        assert_eq!((row.measured, row.tokens), (1, 56));
        assert!(rows.iter().any(|r| r.profile == "plus" && r.measured == 1));
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
        assert!(store.usage_report(16, 20).unwrap().is_empty());
    }
}
