use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use serde::{Deserialize, Serialize};

// A snapshot for one Pult request. Cached tokens are a subset of input and
// reasoning tokens a subset of output. Never add either subset to the total.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Breakdown {
    pub calls: i64,
    pub input: i64,
    pub cached: i64,
    pub output: i64,
    pub reasoning: i64,
}

impl Breakdown {
    fn valid(&self, tokens: i64) -> bool {
        self.calls > 0
            && self.input.checked_add(self.output) == Some(tokens)
            && (0..=self.input).contains(&self.cached)
            && (0..=self.output).contains(&self.reasoning)
    }

    pub(crate) fn observe(&mut self, last: &serde_json::Value, tokens: i64) {
        let count = |key: &str| last[key].as_i64().unwrap_or(-1);
        let sample = Self {
            calls: 1,
            input: count("inputTokens"),
            cached: count("cachedInputTokens"),
            output: count("outputTokens"),
            reasoning: count("reasoningOutputTokens"),
        };
        if sample.valid(tokens) {
            self.add(sample);
        }
    }

    pub(crate) fn add(&mut self, other: Self) {
        self.calls = self.calls.saturating_add(other.calls);
        self.input = self.input.saturating_add(other.input);
        self.cached = self.cached.saturating_add(other.cached);
        self.output = self.output.saturating_add(other.output);
        self.reasoning = self.reasoning.saturating_add(other.reasoning);
    }

    pub(crate) fn record(
        &self,
        db: &rusqlite::Connection,
        turn: i64,
        total: Option<i64>,
    ) -> Result<()> {
        // Old CLI versions can omit some fields. Never label partial detail as complete.
        if self.calls == 0 {
            return Ok(());
        }
        let snapshot = total
            .filter(|&n| self.valid(n))
            .map(|_| serde_json::json!(self).to_string());
        db.execute(
            "INSERT INTO turn_context_info(turn,session_hash,info)
             VALUES(?1,'',json_object('shared',json_array(),'followUps',json_array(),'breakdown',json(?2)))
             ON CONFLICT(turn) DO UPDATE SET info=json_set(info,'$.breakdown',json(?2))",
            rusqlite::params![turn, snapshot],
        )?;
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct WorkerUsage {
    pub profile: String,
    pub tokens: Option<i64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageRow {
    day: i64,
    project: String,
    chat: String,
    profile: String,
    model: String,
    partial_leader: bool,
    worker_calls: i64,
    worker_measured: i64,
    worker_tokens: i64,
    helper_calls: i64,
    helper_measured: i64,
    helper_tokens: i64,
    detailed: i64,
    breakdown: Breakdown,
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
                    coalesce(t.model,''), CASE WHEN json_valid(i.info) THEN json_extract(i.info,'$.helperUsage') END,
                    CASE WHEN json_valid(i.info) THEN json_extract(i.info,'$.breakdown') END,
                    CASE WHEN json_valid(i.info) THEN json_extract(i.info,'$.teamUsage') END,
                    CASE WHEN json_valid(i.info) THEN json_extract(i.info,'$.partialLeader') END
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
                entry.helper_tokens = entry.helper_tokens.saturating_add(helper.tokens);
                entry.helper_calls += i64::from(helper.calls);
                entry.helper_measured += i64::from(helper.measured);
                entry.tokens = entry.tokens.saturating_add(helper.tokens);
            }
            key.4 = row.get::<_, String>(6)?.trim().to_owned();
            // The leader owns the user request and wall time. Each worker used
            // the same model but its own account, independently of the assistant.
            if let Some(workers) = row
                .get_ref(9)?
                .as_str()
                .ok()
                .and_then(|s| serde_json::from_str::<Vec<WorkerUsage>>(s).ok())
            {
                for worker in workers.into_iter().take(3) {
                    let mut worker_key = key.clone();
                    worker_key.3 = worker.profile;
                    let entry = totals.entry(worker_key).or_insert_with_key(make_row);
                    entry.worker_calls += 1;
                    if let Some(tokens) = worker.tokens.filter(|n| *n >= 0) {
                        entry.worker_measured += 1;
                        entry.worker_tokens = entry.worker_tokens.saturating_add(tokens);
                        entry.tokens = entry.tokens.saturating_add(tokens);
                    }
                }
            }
            let entry = totals.entry(key).or_insert_with_key(make_row);
            entry.partial_leader |= row.get_ref(10)?.as_i64().ok() == Some(1);
            entry.requests += 1;
            if let Some(ms) = row.get::<_, Option<i64>>(4)? {
                entry.timed += 1;
                entry.elapsed += ms;
            }
            if let Some(count) = row.get::<_, Option<i64>>(5)? {
                if let Some(detail) = row
                    .get_ref(8)?
                    .as_str()
                    .ok()
                    .and_then(|s| serde_json::from_str::<Breakdown>(s).ok())
                    .filter(|d| d.valid(count))
                {
                    entry.detailed += 1;
                    entry.breakdown.add(detail);
                }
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
        let mut detail = Breakdown {
            calls: 1,
            input: 200,
            cached: 100,
            output: 20,
            reasoning: 5,
        };
        detail.record(&db, 1, Some(220)).unwrap();
        detail.add(Breakdown {
            calls: 1,
            input: 180,
            cached: 160,
            output: 50,
            reasoning: 10,
        });
        detail.record(&db, 1, Some(450)).unwrap();
        detail.record(&db, 2, Some(40)).unwrap();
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
        assert_eq!(find("astra").detailed, 1);
        assert_eq!(find("sol").detailed, 0);
        assert_eq!(find("sol").helper_tokens, 22);
        let d = find("astra").breakdown;
        assert_eq!(
            (d.calls, d.input, d.cached, d.output, d.reasoning),
            (2, 380, 260, 70, 15)
        );
        let history = store.history("first").unwrap();
        let info = history[0].timeline.as_ref().unwrap();
        assert_eq!(info.breakdown.unwrap().input, 380);
        assert_eq!(info.helper_usage.as_ref().unwrap().tokens, 22);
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
