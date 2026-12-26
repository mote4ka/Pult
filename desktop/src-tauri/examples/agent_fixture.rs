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
    let mut thread = uuid::Uuid::new_v4().to_string();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let data: Value = serde_json::from_str(&line).unwrap();
        let method = data["method"].as_str().unwrap_or("");
        let result = match method {
            "initialize" => json!({"codexHome":std::env::var("CODEX_HOME").unwrap()}),
            "initialized" => continue,
            "config/read" => json!({"config":{"model_provider":"openai","features":{
                "shell_tool":false,"unified_exec":false,"hooks":false,"apps":false,"plugins":false
            }}}),
            "account/read" => {
                json!({"userId":"fixture","account":{"type":"chatgpt","planType":"plus"}})
            }
            "account/rateLimits/read" if data["id"] == 29 => {
                let reset = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_secs()
                    + 2;
                json!({"ordinaryUsageAllowed":false,"rateLimits":{"primary":{"usedPercent":100,"resetsAt":reset}}})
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
            emit(json!({"method":"item/agentMessage/delta","params":{
                "threadId":thread,"turnId":"fixture-turn","delta":"offline "
            }}));
            if std::path::Path::new("night-test").is_file() {
                let mut log = std::fs::OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open("starts.jsonl")
                    .unwrap();
                let text = &data["params"]["input"][0]["text"];
                writeln!(log, "{}", json!([thread, text])).unwrap();
                if text == "night-fixture" {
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
