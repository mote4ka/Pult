//! Public activity only. Never forward raw arguments, reasoning, command output or tool results.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Step {
    Note(String),
    Action(Action),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub detail: String,
    pub duration_ms: Option<u64>,
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<crate::changes::Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

fn clip(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(400).collect()
}

fn filename(path: &str) -> String {
    clip(path.rsplit(['/', '\\']).next().unwrap_or_default())
}

impl Action {
    fn new(id: &str, kind: &str, detail: String, status: &str) -> Self {
        Self {
            id: clip(id),
            kind: kind.into(),
            status: status.into(),
            detail: detail.chars().take(2000).collect(),
            duration_ms: None,
            exit_code: None,
            change: None,
            image: None,
        }
    }

    pub fn project(call: &Value, id: &str) -> Self {
        let kind = match call["tool"].as_str() {
            Some("project_image") if call["arguments"]["mode"] == "send" => "image",
            Some("project_image") => "view",
            Some("project_read" | "project_external_read") => "read",
            Some("project_write" | "project_mkdir") => "write",
            Some("project_delete") => "edit",
            Some("project_fetch") => "search",
            Some("project_mcp" | "suggest_project_action") => "tool",
            Some("project_exec" | "project_git") => "command",
            Some("project_list") => "list",
            _ => "file",
        };
        let path = call["arguments"]["path"].as_str().unwrap_or_default();
        let detail = if kind == "command" || kind == "tool" {
            let args = &call["arguments"];
            if call["tool"] == "suggest_project_action" {
                "suggest_project_action".into()
            } else if call["tool"] == "project_git" {
                match args["action"].as_str() {
                    Some(action @ ("status" | "diff" | "log")) => format!("git {action}"),
                    _ => "git".into(),
                }
            } else {
                filename(args["program"].as_str().unwrap_or_default())
            }
        } else if path.starts_with(['/', '\\']) || path.contains(':') {
            filename(path)
        } else {
            clip(path)
        };
        Self::new(id, kind, detail, "running")
    }

    pub fn plan(params: &Value) -> Option<Self> {
        let plan = params["plan"].as_array()?;
        let status = if plan.iter().all(|row| row["status"] == "completed") {
            "done"
        } else {
            "running"
        };
        let detail = plan
            .iter()
            .take(24)
            .filter_map(|row| {
                let mark = match row["status"].as_str() {
                    Some("completed") => "✓",
                    Some("inProgress") => "→",
                    _ => "·",
                };
                Some(format!("{mark} {}", clip(row["step"].as_str()?)))
            })
            .collect::<Vec<_>>()
            .join("\n");
        (!detail.is_empty()).then(|| Self::new("turn:plan", "plan", detail, status))
    }

    pub fn item(item: &Value, completed: bool) -> Option<Self> {
        let id = item["id"].as_str().filter(|s| !s.is_empty())?;
        let (kind, detail) = match item["type"].as_str()? {
            "commandExecution" => {
                let executable = item["command"]
                    .as_str()
                    .unwrap_or_default()
                    .split_whitespace()
                    .next()
                    .unwrap_or_default();
                ("command", filename(executable.trim_matches('"')))
            }
            "fileChange" => (
                "edit",
                item["changes"]
                    .as_array()?
                    .iter()
                    .take(30)
                    .filter_map(|v| v["path"].as_str().map(filename))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            "imageGeneration" => ("image", "Codex".into()),
            "imageView" => ("view", filename(item["path"].as_str().unwrap_or_default())),
            "webSearch" => ("search", clip(item["query"].as_str().unwrap_or_default())),
            "mcpToolCall" => ("tool", clip(item["tool"].as_str().unwrap_or_default())),
            "dynamicToolCall"
                if !item["tool"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("project_")) =>
            {
                ("tool", clip(item["tool"].as_str().unwrap_or_default()))
            }
            "contextCompaction" => ("compact", String::new()),
            _ => return None,
        };
        let status = if !completed {
            "running"
        } else if matches!(
            item["status"].as_str(),
            Some("error" | "failed" | "declined" | "cancelled" | "canceled" | "interrupted")
        ) || item["success"] == false
            || item["exitCode"].as_i64().is_some_and(|v| v != 0)
        {
            "failed"
        } else {
            "done"
        };
        let mut action = Self::new(id, kind, detail, status);
        action.duration_ms = item["durationMs"].as_u64();
        action.exit_code = item["exitCode"].as_i64();
        Some(action)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{Event, Progress};
    use serde_json::json;

    #[test]
    fn plan_tracks_completion_without_duplicating_the_steps() {
        let mut progress = Progress::default();
        for status in ["inProgress", "completed"] {
            let item = json!({"plan":[{"step":"Check data","status":status}]});
            let action = Action::plan(&item).unwrap();
            assert_eq!(action.status == "done", status == "completed");
            progress.record(&Event::Action(action));
        }
        assert_eq!(progress.steps.len(), 1);
        assert_eq!(json!(progress.steps)[0]["detail"], "✓ Check data");
    }

    #[test]
    fn public_actions_merge_by_id_without_logging_payloads() {
        let item = json!({"type":"commandExecution","id":"a","command":"cargo test --private",
            "aggregatedOutput":"sensitive","exitCode":1,"durationMs":182});
        let mut progress = Progress::default();
        for completed in [false, true] {
            progress.record(&Event::Action(Action::item(&item, completed).unwrap()));
        }
        let stored = json!(progress.steps);
        assert_eq!(stored.as_array().unwrap().len(), 1);
        assert_eq!(stored[0]["status"], "failed");
        assert_eq!(stored[0]["durationMs"], 182);
        assert_eq!(stored[0]["detail"], "cargo");
        assert!(!stored.to_string().contains("sensitive"));
        assert!(Action::item(
            &json!({"type":"reasoning","id":"x","content":["secret"]}),
            true
        )
        .is_none());
        assert!(Action::item(
            &json!({"type":"dynamicToolCall","id":"r","tool":"project_read"}),
            true
        )
        .is_none());
        assert_eq!(
            Action::item(
                &json!({"type":"imageView","id":"x","path":"/private/example.png"}),
                true
            )
            .unwrap()
            .detail,
            "example.png"
        );
        let legacy: Vec<Step> = serde_json::from_str(r#"["old"]"#).unwrap();
        assert_eq!(legacy, [Step::Note("old".into())]);
    }
}
