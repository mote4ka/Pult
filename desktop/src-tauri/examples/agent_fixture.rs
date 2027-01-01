//! Offline stdio fixture for scripts/test-background.py. No network or credentials.
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn emit(message: Value) {
    println!("{message}");
    io::stdout().flush().unwrap();
}

fn tool(thread: &str, id: i32, name: &str, args: Value) {
    emit(json!({"method":"item/tool/call","id":id,"params":{
        "threadId":thread,"turnId":"fixture-turn","tool":name,"arguments":args
    }}));
}
fn assign(thread: &str, id: i32, args: Value) {
    tool(
        thread,
        id,
        "project_exec",
        json!({"program":"pult-team","cwd":".","args":args}),
    );
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("codex 0.1.0");
        return;
    }
    let home = std::env::var("CODEX_HOME").unwrap_or_default();
    let profile = std::path::Path::new(&home)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let pool =
        std::path::Path::new("night-test").is_file() && uuid::Uuid::parse_str(profile).is_ok();
    let user = if pool { profile } else { "fixture" };
    let team = std::path::Path::new("orchestrator-test").is_file();
    let delegation = std::env::args().any(|a| a == "features.multi_agent_v2_dynamic_tools=true");
    let agent_limit = std::env::args().find_map(|s| {
        s.strip_prefix("agents.max_concurrent_threads_per_session=")
            .map(str::to_owned)
    });
    let mut instructions = String::new();
    let mut thread = uuid::Uuid::new_v4().to_string();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let data: Value = serde_json::from_str(&line).unwrap();
        let method = data["method"].as_str().unwrap_or("");
        if team && method.is_empty() {
            let id = data["id"].as_i64().unwrap();
            let reply = &data["result"];
            assert_eq!(reply["success"], !matches!(id, 206 | 208), "{reply}");
            match id {
                201 | 202 => {
                    assign(
                        &thread,
                        if id == 201 { 208 } else { 209 },
                        json!(["verify", ".", "npm:test"]),
                    );
                    continue;
                }
                208 => {
                    assert!(reply["contentItems"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("Check failed."));
                    assign(&thread, 202, json!(["1", "revise"]));
                    continue;
                }
                209 => {
                    assert!(reply["contentItems"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("Check passed"));
                    assign(&thread, 203, json!(["approve"]));
                    continue;
                }
                204 | 214 => {
                    tool(
                        &thread,
                        id as i32 + 20,
                        "project_exec",
                        json!({"program":"pult-probe","args":["--version"],"cwd":"."}),
                    );
                    continue;
                }
                224 | 234 => {
                    assert!(reply["contentItems"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("codex 0.1.0"));
                    if id == 224 {
                        assign(&thread, 205, json!(["2", "shared write"]));
                        continue;
                    }
                }
                206 => {
                    assert!(reply["contentItems"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("Orchestrator is off"));
                    tool(
                        &thread,
                        207,
                        "project_write",
                        json!({"path":"solo.txt","content":"ordinary turn"}),
                    );
                    continue;
                }
                210 | 212 => {
                    let before = if id == 210 { "seed" } else { "draft" };
                    let after = if id == 210 { "draft" } else { "revised" };
                    assert_eq!(reply["contentItems"][0]["text"], before);
                    tool(
                        &thread,
                        id as i32 + 1,
                        "project_write",
                        json!({"path":"new.py","content":after}),
                    );
                    continue;
                }
                211 => {
                    tool(
                        &thread,
                        215,
                        "project_write",
                        json!({"path":"optional.md","content":"unselected"}),
                    );
                    continue;
                }
                203 | 205 | 207 | 215 | 213 => (),
                _ => panic!("unexpected tool id {id}"),
            }
            emit(
                json!({"method":"turn/completed","params":{"threadId":thread,
                "turn":{"id":"fixture-turn","status":"completed"}}}),
            );
            continue;
        }
        let result = match method {
            "initialize" => json!({"codexHome":std::env::var("CODEX_HOME").unwrap()}),
            "initialized" => continue,
            "config/read" => json!({"config":{"model_provider":"openai","features":{
                "shell_tool":false,"unified_exec":false,"hooks":false,"apps":false,"plugins":false,
                "multi_agent_v2_dynamic_tools":delegation
            }}}),
            "experimentalFeature/list" => {
                json!({"data":[{"name":"multi_agent_v2","enabled":delegation}]})
            }
            "account/read" if team && profile == "00000000-0000-0000-0000-000000000004" => {
                emit(json!({"id":data["id"],"error":{"code":-32000,"message":"fixture expired"}}));
                continue;
            }
            "account/read" => {
                json!({"userId":user,"account":{"type":"chatgpt","planType":"plus"}})
            }
            "account/rateLimits/read" if data["id"] == 29 => {
                let reset = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_secs()
                    + 2;
                json!({"ordinaryUsageAllowed":false,"rateLimits":{"primary":{"usedPercent":100,"resetsAt":reset}}})
            }
            "account/rateLimits/read" if team => {
                let used = if pool {
                    profile.as_bytes().last().unwrap() - b'0'
                } else {
                    8
                };
                json!({"ordinaryUsageAllowed":true,"rateLimits":{
                    "primary":{"usedPercent":used,"windowDurationMins":300},
                    "secondary":{"usedPercent":55,"windowDurationMins":10080}
                }})
            }
            "account/rateLimits/read" => {
                json!({"ordinaryUsageAllowed":true,"rateLimits":{"primary":{"usedPercent":10}}})
            }
            "model/list" => json!({"data":[{"model":"test","isDefault":true}]}),
            "thread/turns/list" => json!({"data":[{"id":"fixture-turn","status":"failed"}]}),
            "thread/start" | "thread/resume" => {
                if team {
                    instructions = data["params"]["developerInstructions"]
                        .as_str()
                        .unwrap()
                        .to_string();
                    if pool && instructions.contains("same live project") {
                        assert_eq!(data["params"]["ephemeral"], true);
                        for name in [
                            "project_exec",
                            "project_delete",
                            "project_git",
                            "project_write",
                            "project_fetch",
                        ] {
                            assert!(
                                data["params"]["dynamicTools"]
                                    .as_array()
                                    .unwrap()
                                    .iter()
                                    .any(|tool| tool["name"] == name),
                                "{name}"
                            );
                        }
                    }
                }
                if method == "thread/resume" {
                    thread = data["params"]["threadId"].as_str().unwrap().to_string();
                }
                json!({"thread":{"id":thread},"model":"test","modelProvider":"openai",
                "sandbox":{"type":"readOnly"},"cwd":data["params"]["cwd"]})
            }
            "turn/start" => json!({"turn":{"id":"fixture-turn"}}),
            "turn/steer" => json!({"turnId":"fixture-turn"}),
            "turn/interrupt" => break,
            _ => panic!("unexpected method {method}"),
        };
        emit(json!({"id":data["id"],"result":result}));
        if method == "turn/start" {
            let delegated;
            let delta = if delegation {
                delegated = format!("offline agents={} ", agent_limit.as_deref().unwrap());
                delegated.as_str()
            } else if user.ends_with("000000000002") {
                "offline second-progress "
            } else {
                "offline "
            };
            emit(json!({"method":"item/agentMessage/delta","params":{
                "threadId":thread,"turnId":"fixture-turn","delta":delta
            }}));
            if std::path::Path::new("night-test").is_file() {
                // Concurrent test processes must not interleave JSON writes.
                let path = if team && pool {
                    format!("worker-{profile}.jsonl")
                } else {
                    "starts.jsonl".into()
                };
                let mut log = std::fs::OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open(path)
                    .unwrap();
                let text = &data["params"]["input"][0]["text"];
                writeln!(log, "{}", json!([thread, text])).unwrap();
                if team {
                    if !pool {
                        assert!(!instructions.contains("lead the Pult orchestrator"));
                        let active = &data["params"]["collaborationMode"]["settings"];
                        assert_eq!(active["model"], data["params"]["model"]);
                        assert_eq!(active["reasoning_effort"], data["params"]["effort"]);
                        instructions = active["developer_instructions"]
                            .as_str()
                            .unwrap()
                            .to_string();
                    }
                    let full = text.as_str().unwrap();
                    let prompt = full.split("\n\n[Pult · user selection").next().unwrap();
                    let expected = if pool {
                        if instructions.contains("same live project") {
                            Some("3")
                        } else if profile.ends_with('1') {
                            Some("1")
                        } else if profile.ends_with('3') {
                            Some("8")
                        } else {
                            None
                        }
                    } else if prompt.starts_with("orchestrator-fixture") {
                        Some("2")
                    } else {
                        None
                    };
                    assert_eq!(agent_limit.as_deref(), expected);
                    assert_eq!(delegation, expected.is_some());
                    assert_eq!(full.contains("Use Codex subagents throughout"), delegation);
                    if !pool {
                        assert!(!instructions.contains("Do not call pult-team"));
                        if prompt.starts_with("solo-fixture")
                            || prompt.starts_with("ordinary-first")
                        {
                            assert!(instructions.contains("Normal project turn"));
                        } else {
                            assert!(instructions
                                .contains("this turn only you lead the Pult orchestrator"));
                        }
                    }
                    if !pool && prompt.starts_with("orchestrator-fixture") {
                        assign(&thread, 201, json!(["3", "docs", "1", "ui", "2", "api"]));
                        continue;
                    }
                    if !pool && prompt.starts_with("shared-fixture") {
                        assert!(
                            prompt.contains("Shared project.")
                                && prompt.contains("\"terminal\":\"ask\"")
                        );
                        assert!(!prompt.contains("Workers have file tools only"));
                        tool(
                            &thread,
                            204,
                            "project_write",
                            json!({"path":"leader.txt","content":"leader"}),
                        );
                        continue;
                    }
                    if !pool && prompt.starts_with("solo-fixture") {
                        assert!(
                            prompt.contains("Orchestrator is off") && !prompt.contains("Worker 1:")
                        );
                        assign(&thread, 206, json!(["1", "ignored"]));
                        continue;
                    }
                    if pool && (prompt.ends_with("\"ui\"") || prompt.ends_with("\"revise\"")) {
                        let call = if prompt.ends_with("\"ui\"") { 210 } else { 212 };
                        tool(&thread, call, "project_read", json!({"path":"new.py"}));
                        continue;
                    }
                    if pool && prompt.ends_with("\"shared write\"") {
                        assert!(
                            instructions.contains("same live project")
                                && instructions.contains("\"terminal\":\"ask\"")
                        );
                        tool(
                            &thread,
                            214,
                            "project_write",
                            json!({"path":"worker.txt","content":"shared"}),
                        );
                        continue;
                    }
                }
                if text == "night-fixture"
                    || text == "pool-fixture"
                    || (user.ends_with("000000000002")
                        && text.as_str().is_some_and(|s| s.contains("pool-fixture")))
                {
                    emit(
                        json!({"method":"turn/completed","params":{"threadId":thread,
                            "turn":{"id":"fixture-turn","status":"failed","error":{"codexErrorInfo":"usageLimitExceeded"}}
                        }}),
                    );
                    continue;
                }
            }
            let id = thread.clone();
            std::thread::spawn(move || {
                // A file barrier lets the test deliberately fill both slots.
                for _ in 0..600 {
                    if std::path::Path::new("finish").is_file() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                emit(json!({"method":"item/agentMessage/delta","params":{
                    "threadId":id,"turnId":"fixture-turn","delta":"result"
                }}));
                emit(json!({"method":"turn/completed","params":{"threadId":id,
                    "turn":{"id":"fixture-turn","status":"completed"}
                }}));
            });
        }
    }
}
