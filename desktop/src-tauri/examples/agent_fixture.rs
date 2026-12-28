//! Offline stdio fixture for scripts/test-background.py. No network or credentials.
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn emit(message: Value) {
    println!("{message}");
    io::stdout().flush().unwrap();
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
    let mut thread = uuid::Uuid::new_v4().to_string();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let data: Value = serde_json::from_str(&line).unwrap();
        let method = data["method"].as_str().unwrap_or("");
        if team && data["id"] == 201 && method.is_empty() {
            assert_eq!(data["result"]["success"], true);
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
                "shell_tool":false,"unified_exec":false,"hooks":false,"apps":false,"plugins":false
            }}}),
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
                if std::path::Path::new("plan-test").is_file() {
                    assert_eq!(method, "thread/start");
                    assert_eq!(data["params"]["ephemeral"], true);
                    assert_eq!(data["params"]["sandbox"], "read-only");
                    assert!(data["params"]["dynamicTools"].is_null());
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
            let delta = if user.ends_with("000000000002") {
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
                if team
                    && !pool
                    && text
                        .as_str()
                        .is_some_and(|s| s.starts_with("orchestrator-fixture"))
                {
                    emit(json!({"method":"item/tool/call","id":201,"params":{
                        "threadId":thread,"turnId":"fixture-turn","tool":"project_exec",
                        "arguments":{"program":"pult-team","cwd":".","args":["3","docs","1","ui","2","api"]}
                    }}));
                    continue;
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
