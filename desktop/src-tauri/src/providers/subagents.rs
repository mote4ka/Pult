//! Normalize native Codex collaboration events for the parent turn only.
//! Prompts, results and child thread identifiers stay on the CLI pipe.
use super::activity::Action;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Roster(BTreeMap<String, Action>);

impl Roster {
    fn update(
        &mut self,
        thread: &str,
        state: &str,
        path: Option<&str>,
        model: Option<&str>,
    ) -> Option<Action> {
        if thread.is_empty()
            || thread.len() > 128
            || !thread
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        {
            return None;
        }
        // Ignore unknown events before allocating an index or changing the label.
        let previous = self.0.get(thread).map(|a| a.status.as_str());
        let status = match state {
            "completed" => "done",
            "errored" | "interrupted" | "notFound" => "failed",
            "shutdown" if previous == Some("done") => "done",
            "shutdown" => "failed",
            "started" | "interacted" | "running" | "pendingInit" => "running",
            _ => return None,
        };
        let index = self.0.len() + 1;
        if index > 32 && !self.0.contains_key(thread) {
            return None;
        }
        let entry = self.0.entry(thread.to_string()).or_insert_with(|| Action {
            id: format!("subagent:{index}"),
            kind: "subagent".into(),
            status: String::new(),
            detail: format!("#{index}"),
            duration_ms: None,
            exit_code: None,
            change: None,
        });
        let old = entry.clone();
        let short = |v: &str| {
            !v.is_empty()
                && v.len() <= 64
                && v.chars().all(|c| c.is_alphanumeric() || "-_. ".contains(c))
        };
        if let Some(name) = path.and_then(|s| s.rsplit('/').next()).filter(|s| short(s)) {
            let previous = entry.detail.split_once(" · ").map(|(_, m)| m);
            entry.detail = match model.filter(|v| short(v)).or(previous) {
                Some(m) => format!("{name} · {m}"),
                None => name.to_owned(),
            };
        } else if let Some(m) = model.filter(|v| short(v)) {
            entry.detail = format!("{} · {m}", entry.detail.split(" · ").next()?);
        }
        entry.status = status.into();
        (old != *entry).then(|| entry.clone())
    }

    pub(super) fn observe(&mut self, item: &Value, parent: &str, completed: bool) -> Vec<Action> {
        let mut changes = Vec::new();
        let model = item["model"].as_str();
        match item["type"].as_str() {
            Some("subAgentActivity") => {
                let key = item["agentThreadId"].as_str().unwrap_or_default();
                if key != parent {
                    if let Some(a) = self.update(
                        key,
                        item["kind"].as_str().unwrap_or_default(),
                        item["agentPath"].as_str(),
                        model,
                    ) {
                        changes.push(a)
                    }
                }
            }
            Some("collabAgentToolCall") if item["senderThreadId"] == parent => {
                let states = &item["agentsStates"];
                let targets = item["receiverThreadIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s.as_str());
                let known = states
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.keys())
                    .map(String::as_str);
                for key in targets.chain(known).take(64) {
                    if key == parent {
                        continue;
                    }
                    let fallback = match item["tool"].as_str() {
                        _ if matches!(item["status"].as_str(), Some("failed" | "interrupted")) => {
                            ""
                        }
                        Some(
                            "spawnAgent" | "resumeAgent" | "followupTask" | "followUpTask"
                            | "sendInput",
                        ) => "started",
                        Some("interruptAgent") if completed => "interrupted",
                        Some("closeAgent") if completed => "shutdown",
                        _ => "",
                    };
                    let status = states[key]["status"].as_str().unwrap_or(fallback);
                    if !status.is_empty() {
                        if let Some(a) = self.update(key, status, None, model) {
                            changes.push(a)
                        }
                    }
                }
            }
            _ => (),
        }
        changes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn invalid_events_do_not_consume_slots_or_change_agents() {
        let mut roster = Roster::default();
        for key in ["", "invalid/path", "root", "other"] {
            let item = json!({"type":"subAgentActivity","agentThreadId":key,"kind":"unknown"});
            assert!(roster.observe(&item, "root", true).is_empty());
        }
        let failed = json!({"type":"collabAgentToolCall","senderThreadId":"root","tool":"spawnAgent",
            "status":"interrupted","receiverThreadIds":["c"]});
        assert!(roster.observe(&failed, "root", true).is_empty());
        let item = json!({"type":"subAgentActivity","agentThreadId":"c","kind":"started",
            "agentPath":"/root/check","model":"test"});
        let first = &roster.observe(&item, "root", true)[0];
        assert_eq!(first.id, "subagent:1");
        assert_eq!(first.detail, "check · test");
        assert!(roster.observe(&item, "c", true).is_empty());
        assert!(roster.observe(&item, "root", true).is_empty());
    }

    #[test]
    fn later_work_reuses_an_idle_agent_or_adds_a_distinct_child() {
        let mut roster = Roster::default();
        let activity = |kind: &str| {
            json!({"type":"subAgentActivity","kind":kind,
            "agentThreadId":"child","agentPath":"/root/reviewer"})
        };
        let first = roster.observe(&activity("started"), "root", true);
        let done = roster.observe(&activity("completed"), "root", true);
        assert_eq!(done[0].status, "done");
        let call = |tool: &str, target: &str| {
            json!({"type":"collabAgentToolCall",
            "senderThreadId":"root","tool":tool,"receiverThreadIds":[target]})
        };
        for tool in ["followupTask", "followUpTask", "sendInput"] {
            let again = roster.observe(&call(tool, "child"), "root", false);
            assert_eq!(again[0].id, first[0].id);
            assert_eq!(again[0].status, "running");
            assert!(roster
                .observe(&activity("started"), "root", true)
                .is_empty());
            assert_eq!(
                roster.observe(&activity("completed"), "root", true)[0].status,
                "done"
            );
        }
        let other = roster.observe(&call("spawnAgent", "other"), "root", true);
        assert_ne!(other[0].id, first[0].id);
    }

    #[test]
    fn both_protocols_merge_without_forwarding_prompts_or_results() {
        let mut roster = Roster::default();
        let mut spawn = json!({"type":"collabAgentToolCall","tool":"spawnAgent","senderThreadId":"root","prompt":"hidden",
            "receiverThreadIds":["child"],"model":"codex","agentsStates":{"child":{"status":"running","message":"hidden"}}});
        assert!(roster.observe(&spawn, "other", true).is_empty());
        let start = roster.observe(&spawn, "root", true);
        assert_eq!(start.len(), 1);
        assert_eq!(start[0].status, "running");
        assert!(roster.observe(&spawn, "root", true).is_empty());
        let end=roster.observe(&json!({"type":"subAgentActivity","kind":"completed","agentPath":"/root/reviewer","agentThreadId":"child"}),"root",true);
        assert_eq!(end[0].id, start[0].id);
        assert_eq!(end[0].detail, "reviewer · codex");
        assert_eq!(end[0].status, "done");
        assert!(!serde_json::to_string(&start).unwrap().contains("hidden"));
        spawn["agentsStates"] = json!({"second":{"status":"errored"}});
        spawn["receiverThreadIds"] = json!([]);
        assert_eq!(roster.observe(&spawn, "root", true)[0].status, "failed");
    }
}
