use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use serde::Serialize;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageRow {
    day: i64,
    project: String,
    chat: String,
    profile: String,
    model: String,
    helper_calls: i64,
    helper_measured: i64,
    requests: i64,
    timed: i64,
    elapsed: i64,
    measured: i64,
    tokens: i64,
}

impl Store {
    // Bounds are local calendar midnights converted to Unix milliseconds by the UI.
    // Count each recorded request once, even if it ended early or lacks metrics.
    pub(crate) fn usage_report(&self, midnights: &[i64]) -> Result<Vec<UsageRow>> {
        if !(2..=32).contains(&midnights.len()) || midnights.windows(2).any(|w| w[0] >= w[1]) {
            return Err(Failure("Invalid reporting period."));
        }
        let db = self.open()?;
        let mut query = db.prepare(
            "SELECT t.created, t.project, t.chat, t.profile, d.elapsed, d.tokens,
                    coalesce(t.model,''), CASE WHEN json_valid(i.info) THEN json_extract(i.info,'$.helperUsage') END
             FROM turns t LEFT JOIN turn_details d ON d.turn=t.id
             LEFT JOIN turn_context_info i ON i.turn=t.id
             WHERE t.created >= ?1 AND t.created < ?2 AND t.chat IS NOT NULL",
        )?;
        let mut rows = query.query([midnights[0], midnights[midnights.len() - 1]])?;
        let mut totals = std::collections::BTreeMap::new();
        let make_row = |k: &(i64, String, String, String, String)| UsageRow {
            day: k.0,
            project: k.1.clone(),
            chat: k.2.clone(),
            profile: k.3.clone(),
            model: k.4.clone(),
            ..Default::default()
        };
        while let Some(row) = rows.next()? {
            let time: i64 = row.get(0)?;
            // Calendar days can span 23 or 25 hours. Use the same boundaries as the UI.
            let day = midnights[midnights.partition_point(|&start| start <= time) - 1];
            let mut key = (
                day,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                String::new(),
            );
            // Time and user requests belong to the parent turn. Independent
            // verification calls add only their own measured tokens and counts.
            if let Some(helper) = row
                .get_ref(7)?
                .as_str()
                .ok()
                .and_then(|s| serde_json::from_str::<crate::providers::checks::HelperUsage>(s).ok())
                .filter(|h| h.calls > 0 && h.measured <= h.calls && h.tokens >= 0)
            {
                key.4 = helper.model.trim().to_owned();
                let entry = totals.entry(key.clone()).or_insert_with_key(make_row);
                entry.helper_calls += i64::from(helper.calls);
                entry.helper_measured += i64::from(helper.measured);
                entry.tokens = entry.tokens.saturating_add(helper.tokens);
            }
            key.4 = row.get::<_, String>(6)?.trim().to_owned();
            let entry = totals.entry(key).or_insert_with_key(make_row);
            entry.requests += 1;
            if let Some(ms) = row.get::<_, Option<i64>>(4)? {
                entry.timed += 1;
                entry.elapsed += ms;
            }
            if let Some(count) = row.get::<_, Option<i64>>(5)? {
                entry.measured += 1;
                entry.tokens = entry.tokens.saturating_add(count);
            }
        }
        Ok(totals.into_values().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_history_and_helper_checkpoints_do_not_duplicate_requests() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("source.sqlite"),
        };
        let db = store.open().unwrap();
        db.execute_batch("UPDATE chats SET model='current' WHERE id='first';
            INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat,model) VALUES
            (1,'first','codex','a','private','','','done','',10,'first','astra'),
            (2,'first','codex','a','private','','','done','',11,'first','sol'),
            (3,'first','codex','a','private','','','failed','',12,'first',NULL),
            (4,'first','codex','a','private','','','stopped','',13,'first',' ');
            INSERT INTO turn_details(turn,elapsed,tokens,steps) VALUES
            (1,3200,450,'[]'),(2,500,40,'[]'),(3,350,0,'[]');").unwrap();
        let mut usage = crate::providers::checks::HelperUsage {
            model: " sol ".into(),
            calls: 1,
            measured: 1,
            tokens: 8,
        };
        usage.record(&db, 1).unwrap();
        usage.calls = 2;
        usage.measured = 2;
        usage.tokens = 22;
        usage.record(&db, 1).unwrap();
        crate::context_log::Info::default()
            .record(&db, 1, "session")
            .unwrap();
        usage.model = "Ollama · local".into();
        usage.measured = 1;
        usage.record(&db, 2).unwrap();
        // Keep measured usage even if the historical model label is missing.
        usage.model = " ".into();
        usage.calls = 1;
        usage.tokens = 3;
        usage.record(&db, 3).unwrap();
        let rows = store.usage_report(&[10, 14]).unwrap();
        assert_eq!(rows.len(), 4);
        let find = |id: &str| rows.iter().find(|r| r.model == id).unwrap();
        assert_eq!(find("astra").tokens, 450);
        assert_eq!(
            (
                find("sol").tokens,
                find("sol").helper_calls,
                find("sol").elapsed
            ),
            (62, 2, 500)
        );
        assert_eq!((find("").measured, find("").requests), (1, 2));
        assert_eq!((find("").helper_calls, find("").tokens), (1, 3));
        let local = find("Ollama · local");
        assert_eq!(
            (local.requests, local.helper_measured, local.helper_calls),
            (0, 1, 2)
        );
        assert_eq!(rows.iter().map(|r| r.requests).sum::<i64>(), 4);
        assert_eq!(rows.iter().map(|r| r.tokens).sum::<i64>(), 537);
    }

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
        let rows = store.usage_report(&[10, 15]).unwrap();
        assert_eq!(rows.len(), 3);
        let row = rows.iter().find(|r| r.requests == 3).unwrap();
        assert_eq!((row.timed, row.elapsed), (2, 1500));
        assert_eq!((row.measured, row.tokens), (1, 56));
        assert!(rows.iter().any(|r| r.profile == "plus" && r.measured == 1));
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
        let daily = store.usage_report(&[10, 11, 13, 15]).unwrap();
        assert_eq!(daily.len(), 4);
        assert_eq!((daily[0].day, daily[0].tokens), (10, 56));
        assert_eq!((daily[1].day, daily[1].measured), (11, 0));
        assert_eq!(daily.iter().map(|r| r.requests).sum::<i64>(), 5);
        assert!(store.usage_report(&[16, 20]).unwrap().is_empty());
        assert!(store.usage_report(&[11, 10]).is_err());
        assert!(store.usage_report(&[]).is_err());
    }
}
