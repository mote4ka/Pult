//! Normalize native Codex collaboration events for the parent turn only.
//! Prompts, results and child thread identifiers stay on the CLI pipe.
use super::activity::Action;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Roster {
    actions: BTreeMap<String, Action>,
    timers: BTreeMap<String, tokio::time::Instant>,
    calls: BTreeSet<(String, String)>,
    latest: BTreeMap<String, String>,
    live: BTreeMap<String, Option<String>>,
    retired: BTreeSet<String>,
}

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
        let previous = self.actions.get(thread).map(|a| a.status.as_str());
        let status = match state {
            "completed" => "done",
            "errored" | "interrupted" | "notFound" | "failed" => "failed",
            "shutdown" if previous == Some("done") => "done",
            "shutdown" => "failed",
            "started" | "interacted" | "running" | "pendingInit" => "running",
            _ => return None,
        };
        let index = self.actions.len() + 1;
        if index > 256 && !self.actions.contains_key(thread) {
            return None;
        }
        // Use the same lifecycle for the timer and the read grant. A stale
        // completion must never re-open access for a different child turn.
        if status != "running" {
            if let Some(Some(turn)) = self.live.remove(thread) {
                self.retired.insert(turn);
            }
        } else if super::valid_id(thread) {
            self.live.entry(thread.to_owned()).or_default();
        }
        let entry = self
            .actions
            .entry(thread.to_string())
            .or_insert_with(|| Action {
                id: format!("subagent:{index}"),
                kind: "subagent".into(),
                status: String::new(),
                detail: format!("#{index}"),
                duration_ms: None,
                exit_code: None,
                change: None,
                image: None,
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
        // Sum active intervals only. Neither repeated notifications nor time
        // spent waiting for a follow-up should inflate a child's duration.
        if status == "running" {
            self.timers
                .entry(thread.to_owned())
                .or_insert_with(tokio::time::Instant::now);
        } else if let Some(started) = self.timers.remove(thread) {
            entry.duration_ms = Some(
                entry
                    .duration_ms
                    .unwrap_or_default()
                    .saturating_add(started.elapsed().as_millis() as u64),
            );
        }
        entry.status = status.into();
        (old != *entry).then(|| entry.clone())
    }

    pub(super) fn finish(&mut self) -> Vec<Action> {
        let open: Vec<_> = self.timers.keys().cloned().collect();
        open.iter()
            .filter_map(|id| self.update(id, "interrupted", None, None))
            .collect()
    }

    pub(super) fn observe(&mut self, item: &Value, parent: &str, completed: bool) -> Vec<Action> {
        let mut changes = Vec::new();
        let model = item["model"].as_str();
        match item["type"].as_str() {
            Some("subAgentActivity") => {
                let key = item["agentThreadId"].as_str().unwrap_or_default();
                if item["agentPath"]
                    .as_str()
                    .is_some_and(|p| p.trim_matches('/').split('/').count() > 2)
                {
                    return changes;
                }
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
                let targets: BTreeSet<_> = item["receiverThreadIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .take(32)
                    .collect();
                let known = states
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.keys())
                    .map(String::as_str);
                let failed = matches!(item["status"].as_str(), Some("failed" | "interrupted"));
                let tool = item["tool"].as_str();
                let starts = matches!(
                    tool,
                    Some(
                        "spawnAgent"
                            | "resumeAgent"
                            | "followupTask"
                            | "followUpTask"
                            | "sendInput"
                    )
                );
                for key in targets
                    .iter()
                    .copied()
                    .chain(known.filter(|k| !targets.contains(k)))
                    .take(64)
                {
                    if key == parent {
                        continue;
                    }
                    let mut duplicate = false;
                    if starts && targets.contains(key) {
                        if let Some(id) = item["id"].as_str().filter(|s| !s.is_empty()) {
                            duplicate = !self.calls.insert((id.into(), key.into()));
                            if !duplicate {
                                self.latest.insert(key.into(), id.into());
                            } else if self.latest.get(key).map(String::as_str) != Some(id) {
                                // A previous call finished after the next round had started.
                                continue;
                            }
                        } else {
                            duplicate = completed && self.actions.contains_key(key);
                        }
                    }
                    let reported = states[key]["status"].as_str();
                    let status = match reported {
                        Some(
                            s @ ("completed" | "failed" | "errored" | "interrupted" | "notFound"
                            | "shutdown"),
                        ) => s,
                        _ if !targets.contains(key) => continue,
                        _ if failed && starts && self.timers.contains_key(key) => "failed",
                        _ if failed => continue,
                        _ if completed && tool == Some("interruptAgent") => "interrupted",
                        _ if completed && tool == Some("closeAgent") => "shutdown",
                        // A receiver may first appear on item/completed.
                        _ if starts && !duplicate => "started",
                        _ => continue,
                    };
                    if let Some(a) = self.update(key, status, None, model) {
                        changes.push(a);
                    }
                }
            }
            _ => (),
        }
        changes
    }

    pub(super) fn allow(&mut self, params: &Value, parent_turn: &str) -> bool {
        let (Some(key), Some(turn)) = (params["threadId"].as_str(), params["turnId"].as_str())
        else {
            return false;
        };
        let Some(active) = self.live.get_mut(key) else {
            return false;
        };
        if turn == parent_turn || turn.is_empty() || turn.len() > 128 || self.retired.contains(turn)
        {
            return false;
        }
        let args = &params["arguments"];
        let allowed = match params["tool"].as_str() {
            Some("project_list" | "project_read") => args["path"].as_str().is_some_and(|path| {
                !path.is_empty()
                    && !path.contains([':', '\\'])
                    && !path.starts_with('/')
                    && !path.split('/').any(|p| p == "..")
            }),
            Some("project_git") => {
                matches!(args["action"].as_str(), Some("status" | "diff" | "log"))
            }
            _ => false,
        };
        allowed && active.get_or_insert_with(|| turn.to_owned()) == turn
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_current_direct_children_can_read_the_project() {
        let child = uuid::Uuid::new_v4().to_string();
        let mut readers = Roster::default();
        let event = |kind: &str| json!({"type":"subAgentActivity","agentThreadId":child,"agentPath":"/root/review","kind":kind});
        let mut call = json!({"threadId":child,"turnId":"a","tool":"project_read","arguments":{"path":"src/lib.rs"}});
        assert!(!readers.allow(&call, "root"));
        readers.observe(&json!({"type":"collabAgentToolCall","tool":"spawnAgent","senderThreadId":"sibling","receiverThreadIds":[child]}),"root", false);
        assert!(!readers.allow(&call, "root"));
        readers.observe(&event("started"), "root", false);
        assert!(readers.allow(&call, "root"));
        for path in [
            "../outside",
            "C:/Users/data",
            "/tmp/private",
            "folder/../secret",
        ] {
            call["arguments"]["path"] = json!(path);
            assert!(!readers.allow(&call, "root"));
        }
        for tool in [
            "project_write",
            "project_delete",
            "project_mkdir",
            "project_exec",
            "project_external_read",
            "project_fetch",
            "project_mcp",
        ] {
            call["tool"] = json!(tool);
            assert!(!readers.allow(&call, "root"));
        }
        call["tool"] = json!("project_git");
        call["arguments"] = json!({"action":"status"});
        assert!(readers.allow(&call, "root"));
        readers.observe(&event("completed"), "root", false);
        assert!(!readers.allow(&call, "root"));
        readers.observe(&json!({"type":"collabAgentToolCall","tool":"followupTask","senderThreadId":"root","receiverThreadIds":[child]}),"root", false);
        assert!(!readers.allow(&call, "root"));
        call["turnId"] = json!("b");
        assert!(readers.allow(&call, "root"));
        call["arguments"]["action"] = json!("push");
        assert!(!readers.allow(&call, "root"));
    }

    #[tokio::test(start_paused = true)]
    async fn elapsed_excludes_idle_time_across_followups() {
        let mut r = Roster::default();
        let event = |kind: &str| json!({"type":"subAgentActivity","agentThreadId":"a","kind":kind});
        r.observe(&event("started"), "root", true);
        tokio::time::advance(std::time::Duration::from_secs(2)).await;
        r.observe(&event("running"), "root", true);
        assert_eq!(
            r.observe(&event("completed"), "root", true)[0].duration_ms,
            Some(2000)
        );
        tokio::time::advance(std::time::Duration::from_secs(60)).await;
        assert!(r.observe(&event("completed"), "root", true).is_empty());
        r.observe(&event("started"), "root", true);
        tokio::time::advance(std::time::Duration::from_secs(3)).await;
        assert_eq!(
            r.observe(&event("completed"), "root", true)[0].duration_ms,
            Some(5000)
        );
        assert!(r.finish().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn late_acknowledgement_does_not_restart_the_clock_or_grant_read_access() {
        let child = uuid::Uuid::new_v4().to_string();
        let mut r = Roster::default();
        let tool = |id: &str| {
            json!({"id":id, "type":"collabAgentToolCall", "tool":"followupTask",
            "senderThreadId":"root","receiverThreadIds":[child],"agentsStates":{child.clone():{"status":"running"}}})
        };
        let call = json!({"threadId":child,"turnId":"late","tool":"project_read","arguments":{"path":"file"}});
        r.observe(&tool("one"), "root", false);
        tokio::time::advance(std::time::Duration::from_secs(2)).await;
        let end = json!({"type":"subAgentActivity","agentThreadId":child,"kind":"completed"});
        assert_eq!(r.observe(&end, "root", true)[0].duration_ms, Some(2000));
        assert!(r.observe(&tool("one"), "root", true).is_empty());
        assert!(!r.allow(&call, "root"));
        tokio::time::advance(std::time::Duration::from_secs(30)).await;
        assert!(r.finish().is_empty());
        assert_eq!(r.observe(&tool("two"), "root", true)[0].status, "running");
        let mut old = tool("one");
        old["agentsStates"][&child]["status"] = json!("completed");
        assert!(r.observe(&old, "root", true).is_empty());
        assert!(r.allow(&call, "root"));
        let failed = json!({"type":"subAgentActivity","agentThreadId":child,"kind":"failed"});
        assert_eq!(r.observe(&failed, "root", true)[0].duration_ms, Some(2000));
        assert!(!r.allow(&call, "root"));
    }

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
