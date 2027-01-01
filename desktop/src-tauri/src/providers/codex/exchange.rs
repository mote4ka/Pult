//! Exercise the real line protocol and select loop with a virtual clock.
use super::*;
use crate::chat::steer::FollowUp;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};
use tokio::time::sleep;

const THREAD: &str = "52ea9858-3fab-40e8-ab5e-c90634ed1f42";

#[tokio::test]
#[ignore = "Checks the signed-in local CLI without sending a message. Set PULT_CLI_TIMINGS=1 for stage timings."]
async fn local_cli_timings() {
    let data = tempfile::tempdir().unwrap();
    let profile = crate::domain::Profile {
        id: "codex".into(),
        provider: "codex".into(),
        name: "local".into(),
        enabled: true,
        event_kind: None,
        event_date: None,
    };
    let config = Config::new(&profile, data.path()).unwrap();
    config.version().await.unwrap();
    let mut client = Client::connect(&config, &[], false, None).await.unwrap();
    if let Ok(id) = std::env::var("CODEX_THREAD_ID") {
        let pipe = client.pipe.as_mut().unwrap();
        rpc(
            pipe,
            20,
            "thread/read",
            json!({"threadId": id, "includeTurns":false}),
            PROTOCOL,
        )
        .await
        .unwrap();
        rpc(
            pipe,
            21,
            "thread/turns/list",
            json!({"threadId": id, "limit":1, "sortDirection":"desc","itemsView":"notLoaded"}),
            PROTOCOL,
        )
        .await
        .unwrap();
    }
    client.close(false).await;
}
#[tokio::test]
#[ignore = "Uses one short request on the signed-in Codex subscription to exercise turn/steer"]
async fn live_follow_up() {
    let data = tempfile::tempdir().unwrap();
    let profile = crate::domain::Profile {
        id: "codex".into(),
        provider: "codex".into(),
        name: "local".into(),
        enabled: true,
        event_kind: None,
        event_date: None,
    };
    let config = Config::new(&profile, data.path()).unwrap();
    let mut probe = Client::connect(&config, &[], false, None).await.unwrap();
    probe.close(false).await;
    assert!(probe.status.ready);
    let mut client = Client::connect(&config, &probe.status.servers, true, None)
        .await
        .unwrap();
    client.status.authorize(&probe.status.identity).unwrap();
    let model = client
        .status
        .models
        .iter()
        .find(|m| m.default)
        .unwrap_or(&client.status.models[0]);
    let generation = Generation {
        service_tier: None,
        model: model.id.clone(),
        effort: model
            .efforts
            .iter()
            .find(|e| e.as_str() == "low")
            .cloned()
            .or_else(|| model.preferred.clone()),
    };
    let (send, inbox) = tokio::sync::mpsc::channel(1);
    let mut progress = Progress {
        inbox: Some(inbox),
        ..Default::default()
    };
    let (message, confirmed) = FollowUp::simulated();
    send.send(message).await.unwrap();
    let result = tokio::time::timeout(
        Duration::from_secs(120),
        client.chat(
            &config,
            None,
            "A short test. Reply with OK unless the next instruction gives a different word.",
            &generation,
            &mut progress,
            &tauri::ipc::Channel::new(|_| Ok(())),
        ),
    )
    .await
    .unwrap();
    client.close(result.is_err()).await;
    let (answer, _) = result.unwrap();
    confirmed.await.unwrap().unwrap();
    assert!(
        answer.trim() == "PULT_OK",
        "The model did not apply the accepted follow-up"
    );
}

struct Server(BufReader<DuplexStream>);
impl Server {
    async fn receive(&mut self, method: &str) -> Value {
        let mut line = String::new();
        self.0.read_line(&mut line).await.unwrap();
        let msg: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(msg["method"], method);
        msg
    }

    async fn send(&mut self, msg: Value) {
        self.0
            .get_mut()
            .write_all(format!("{msg}\n").as_bytes())
            .await
            .unwrap();
    }

    async fn start(&mut self) {
        self.start_tier("fast").await
    }

    async fn start_tier(&mut self, tier: &str) {
        let req = self.receive("thread/start").await;
        self.send(
            json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":req["params"]["cwd"]}}),
        )
        .await;
        let turn = self.receive("turn/start").await;
        assert_eq!(turn["params"]["threadId"], THREAD);
        assert_eq!(turn["params"]["input"][0]["text"], "hello");
        assert_eq!(turn["params"]["serviceTier"], tier);
        assert_eq!(turn["params"]["model"], "test");
        assert_eq!(turn["params"]["effort"], "ultra");
        self.send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
    }

    async fn delta(&mut self, id: &str, text: &str) {
        self.send(json!({"method":"item/agentMessage/delta",
            "params":{"threadId":THREAD,"turnId":id,"delta":text}}))
            .await;
    }

    async fn end(&mut self) {
        self.send(json!({"method":"turn/completed",
            "params":{"threadId":THREAD,"turn":{"id":"current","status":"completed"}}}))
            .await;
    }
}

async fn run(pipe: &mut Pipe, progress: &mut Progress) -> Result<String> {
    run_with_agents(pipe, progress, false).await
}

async fn run_with_agents(
    pipe: &mut Pipe,
    progress: &mut Progress,
    enabled: bool,
) -> Result<String> {
    run_tier(pipe, progress, enabled, Some("fast")).await
}

async fn run_tier(
    pipe: &mut Pipe,
    progress: &mut Progress,
    enabled: bool,
    tier: Option<&str>,
) -> Result<String> {
    let data = tempfile::tempdir().unwrap();
    let profile = crate::domain::Profile {
        id: uuid::Uuid::new_v4().to_string(),
        provider: "codex".into(),
        name: "test".into(),
        enabled: true,
        event_kind: None,
        event_date: None,
    };
    let mut config = Config::new(&profile, data.path())?;
    config.subagents = enabled;
    config.ephemeral = progress.team.is_some();
    let generation = Generation {
        service_tier: tier.map(str::to_owned),
        model: "test".into(),
        effort: Some(if enabled { "medium" } else { "ultra" }.into()),
    };
    let stream = tauri::ipc::Channel::new(|_| Ok(()));
    chat(
        pipe,
        &config,
        None,
        "hello",
        &generation,
        &mut None,
        progress,
        &stream,
    )
    .await
    .map(|p| p.0)
}

#[tokio::test]
async fn fast_and_standard_tiers_count_the_same_measured_tokens() {
    for tier in [None, Some("fast"), Some("priority")] {
        let (mut pipe, remote) = Pipe::simulated();
        let mut server = Server(BufReader::new(remote));
        let mut progress = Progress::default();
        let (reply, ()) = tokio::join!(run_tier(&mut pipe, &mut progress, false, tier), async {
            server.start_tier(tier.unwrap_or("default")).await;
            for (id, total) in [
                ("previous", 900),
                ("current", 1000),
                ("current", 1000),
                ("current", 1100),
                ("current", 1000),
            ] {
                server.send(json!({"method":"thread/tokenUsage/updated","params":{
                    "threadId":THREAD,"turnId":id,"tokenUsage":{"total":{"totalTokens":total},
                    "last":{"totalTokens":100,"inputTokens":80,"cachedInputTokens":30,"outputTokens":20,"reasoningOutputTokens":10}}
                }})).await;
            }
            server.delta("current", "done").await;
            server.end().await;
        });
        reply.unwrap();
        assert_eq!(progress.tokens, Some(200));
        assert_eq!(progress.breakdown.calls, 2);
        assert_eq!(progress.breakdown.input, 160);
        assert_eq!(progress.breakdown.cached, 60);
        assert_eq!(progress.breakdown.reasoning, 20);
    }
}

#[tokio::test]
async fn images_use_authorized_snapshots_and_can_complete_without_text() {
    let (_dir, db, root, id) = crate::files::tests::fixture();
    image::RgbImage::new(8, 8)
        .save(root.join("frame.png"))
        .unwrap();
    let data = std::fs::read(root.join("frame.png")).unwrap();
    let mut files = db.file_area(&id).unwrap().unwrap();
    let operation = uuid::Uuid::new_v4().to_string();
    files.bind(&operation, "codex", Default::default());
    let mut progress = Progress {
        checkpoint: Some(crate::chat::checkpoint::image_fixture(&db, &operation)),
        files: Some(files),
        ..Default::default()
    };
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        server.start().await;
        for (i, path, mode, ok) in [
            (31, "../frame.png", "send", false),
            (32, "frame.png", "view", true),
            (33, "frame.png", "send", true),
        ] {
            server.send(json!({"id":i,"method":"item/tool/call","params":{
                "threadId":THREAD,"turnId":"current","tool":"project_image","arguments":{"path":path,"mode":mode}
            }})).await;
            let mut line = String::new();
            server.0.read_line(&mut line).await.unwrap();
            let result: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(result["result"]["success"], ok);
            assert_eq!(line.contains("data:image/"), mode == "view");
        }
        use base64::Engine;
        for item in [
            json!({"id":"native","type":"imageView","path":root.join("frame.png")}),
            json!({"id":"private","type":"imageView","path":db.file}),
            json!({"id":"generated","type":"imageGeneration","status":"completed","result":base64::engine::general_purpose::STANDARD.encode(data)}),
        ] {
            server.send(json!({"method":"item/completed","params":{"threadId":THREAD,"turnId":"current","item":item}})).await;
        }
        server.end().await;
    });
    assert_eq!(reply.unwrap(), "");
    let rows = json!(progress.steps);
    assert_eq!(rows[0]["status"], "failed");
    assert_eq!(rows[1]["kind"], "view");
    assert_eq!(rows[2]["kind"], "image");
    for i in [1, 2, 3, 5] {
        assert!(rows[i]["image"].is_string());
    }
    assert!(rows[4]["image"].is_null());
    assert!(!rows.to_string().contains("base64"));
    for _ in 0..105 {
        progress.record(&Event::Commentary("more work".into()));
    }
    assert!(progress.delivered_image);
    let stored = db.history(&id).unwrap().pop().unwrap();
    assert_eq!(stored.deliveries.len(), 2);
    assert_eq!(stored.deliveries[0].0, rows[2]["image"]);
    assert_eq!(stored.deliveries[0].1, "frame.png");
    let db = db.open().unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM agent_images", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        4
    );
}

#[tokio::test(start_paused = true)]
async fn active_for_28_minutes_then_completes() {
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let mut progress = Progress::default();
    let start = Instant::now();
    let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        server.start().await;
        for letter in ["a", "b", "c", "d"] {
            sleep(Duration::from_secs(420)).await;
            server.delta("current", letter).await;
        }
        server.end().await;
    });
    assert_eq!(reply.unwrap(), "abcd");
    assert!(start.elapsed() >= Duration::from_secs(28 * 60));
}

#[tokio::test(start_paused = true)]
async fn silent_and_unrelated_traffic_expire_with_the_last_partial_intact() {
    for noise in [true, false] {
        let (mut pipe, remote) = Pipe::simulated();
        let mut server = Server(BufReader::new(remote));
        let mut progress = Progress::default();
        let start = Instant::now();
        let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
            server.start().await;
            server.delta("current", "preserved").await;
            if noise {
                sleep(Duration::from_secs(570)).await;
                server.delta("other", "ignore").await;
                server
                    .send(json!({"method":"item/tool/call","id":9,
                "params":{"threadId":THREAD,"turnId":"other","tool":"project_read"}}))
                    .await;
                let mut denied = String::new();
                server.0.read_line(&mut denied).await.unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&denied).unwrap()["error"]["code"],
                    -32601
                );
                server
                    .send(
                        json!({"method":"account/rateLimits/updated","params":{"threadId":THREAD}}),
                    )
                    .await;
                server
                    .send(
                        json!({"method":"turn/completed","params":{"threadId":THREAD,
                    "turn":{"id":"other","status":"completed"}}}),
                    )
                    .await;
            }
        });
        assert_eq!(reply.unwrap_err().0, SILENT.0);
        assert_eq!(progress.partial, "preserved");
        assert!(start.elapsed() >= IDLE && start.elapsed() < IDLE + Duration::from_secs(1));
    }
}

#[tokio::test(start_paused = true)]
async fn a_late_acknowledgement_never_resends_or_confirms_the_next_follow_up() {
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let (send, inbox) = tokio::sync::mpsc::channel(1);
    let mut progress = Progress {
        inbox: Some(inbox),
        ..Default::default()
    };
    let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        server.start().await;
        let (first, failed) = FollowUp::simulated();
        send.send(first).await.unwrap();
        let request = server.receive("turn/steer").await;
        assert_eq!(request["params"]["expectedTurnId"], "current");
        assert!(failed.await.unwrap().is_err());
        let (second, accepted) = FollowUp::simulated();
        send.send(second).await.unwrap();
        let next = server.receive("turn/steer").await;
        assert_ne!(request["id"], next["id"]);
        server
            .send(json!({"id":request["id"],"result":{"turnId":"current"}}))
            .await;
        server.delta("current", "answer").await;
        server.end().await;
        server
            .send(json!({"id":next["id"],"result":{"turnId":"current"}}))
            .await;
        assert!(accepted.await.is_err());
    });
    assert_eq!(reply.unwrap(), "answer");
}

#[tokio::test(start_paused = true)]
async fn transient_account_error_retries_once_and_ignores_duplicate_responses() {
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let (result, ()) = tokio::join!(
        rpc(
            &mut pipe,
            3,
            "account/read",
            json!({"refreshToken":false}),
            PROTOCOL
        ),
        async {
            let first = server.receive("account/read").await;
            server
                .send(json!({"id":first["id"], "error":{"message":"request timed out"}}))
                .await;
            let second = server.receive("account/read").await;
            assert_ne!(first["id"], second["id"]);
            server
                .send(json!({"id":first["id"], "result":{"stale":true}}))
                .await;
            server
                .send(json!({"id":second["id"], "result":{"fresh":true}}))
                .await;
        }
    );
    assert_eq!(result.unwrap(), json!({"fresh":true}));
    assert!(!transient_read(&json!({"message":"invalid authorization"})));
}

#[tokio::test(start_paused = true)]
async fn a_stalled_rpc_identifies_the_stage() {
    for method in [
        "initialize",
        "config/read",
        "account/read",
        "account/rateLimits/read",
        "model/list",
        "thread/read",
        "thread/turns/list",
        "thread/resume",
    ] {
        let (mut pipe, _server) = Pipe::simulated();
        let start = Instant::now();
        let result = rpc(&mut pipe, 2, method, json!({}), PROTOCOL).await;
        let limit = if method == "thread/resume" {
            IDLE
        } else {
            timing::PREPARE
        };
        assert!(start.elapsed() >= limit && start.elapsed() < limit + Duration::from_secs(1));
        assert!(result.unwrap_err().0.contains("timed out"));
    }
}

#[tokio::test]
#[ignore = "Requires Codex CLI on PATH. Only reads configuration in a fresh temporary profile."]
async fn local_subagent_configuration() {
    let data = tempfile::tempdir().unwrap();
    let profile = crate::domain::Profile {
        id: uuid::Uuid::new_v4().to_string(),
        provider: "codex".into(),
        name: "test".into(),
        enabled: true,
        event_kind: None,
        event_date: None,
    };
    let mut config = Config::new(&profile, data.path()).unwrap();
    for (enabled, limit) in [(true, 1), (true, 8), (false, 4)] {
        config.subagents = enabled;
        config.max_subagents = limit;
        let mut pipe = initialize(&config, &[]).await.unwrap();
        let reply = rpc(
            &mut pipe,
            2,
            "config/read",
            json!({"includeLayers":false}),
            PROTOCOL,
        )
        .await
        .unwrap();
        let cfg = &reply["config"];
        assert_eq!(cfg["features"]["multi_agent_v2"], enabled);
        assert_eq!(cfg["features"]["multi_agent_v2_dynamic_tools"], enabled);
        if enabled {
            assert_eq!(cfg["agents"]["max_concurrent_threads_per_session"], limit);
        }
        assert_eq!(cfg["features"]["shell_tool"], false);
        assert_eq!(subagents_enabled(&mut pipe).await.unwrap(), enabled);
        pipe.finish().await;
    }
}

#[tokio::test(start_paused = true)]
async fn subagents_report_progress_without_stealing_the_parent_reply() {
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let mut progress = Progress::default();
    let (reply, ()) = tokio::join!(run_with_agents(&mut pipe, &mut progress, true), async {
        let start = server.receive("thread/start").await;
        let rules = start["params"]["developerInstructions"].as_str().unwrap();
        assert!(rules.contains("Only use Codex subagent collaboration tools"));
        assert!(rules.contains("followup_task") && rules.contains("spawn_agent"));
        assert!(rules.contains("No project tools are available to subagents"));
        assert!(!rules.contains("Never use tools"));
        server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":start["params"]["cwd"]}})).await;
        let turn = server.receive("turn/start").await;
        assert_eq!(turn["params"]["effort"], "medium");
        let text = turn["params"]["input"][0]["text"].as_str().unwrap();
        assert!(text.starts_with("hello\n\n"));
        assert!(text.contains("Use Codex subagents throughout"));
        assert_eq!(turn["params"]["sandboxPolicy"]["networkAccess"], false);
        server
            .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
        server.send(json!({"method":"item/tool/call","id":97,"params":{"threadId":"child","turnId":"current",
            "tool":"project_read","arguments":{"path":"file"}}})).await;
        let mut line = String::new();
        server.0.read_line(&mut line).await.unwrap();
        let denied: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(denied["id"], 97);
        assert_eq!(denied["error"]["code"], -32601);
        for kind in ["started", "completed"] {
            server.send(json!({"method":"item/completed","params":{"threadId":THREAD,"turnId":"current",
                "item":{"type":"subAgentActivity","id":kind,"kind":kind,"agentThreadId":"child","agentPath":"/root/check"}}})).await;
            server.send(json!({"method":"item/agentMessage/delta","params":{"threadId":"child","turnId":"current","delta":"private"}})).await;
        }
        server.delta("current", "parent").await;
        server.end().await;
    });
    assert_eq!(reply.unwrap(), "parent");
    assert_eq!(progress.steps.len(), 1);
    assert!(
        matches!(&progress.steps[0],Step::Action(a) if a.kind=="subagent" && a.detail=="check" && a.status=="done")
    );
}
#[tokio::test(start_paused = true)]
async fn quota_and_transport_failures_keep_the_partial_reply_without_raw_errors() {
    for (info, reason) in [
        (json!("usageLimitExceeded"), LIMIT),
        (
            json!({"responseStreamDisconnected":{"httpStatusCode":502}}),
            "The connection to Codex was interrupted.",
        ),
        (json!("unknown"), INCOMPLETE.0),
    ] {
        let (mut pipe, remote) = Pipe::simulated();
        let mut server = Server(BufReader::new(remote));
        let mut progress = Progress::default();
        let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
            server.start().await;
            server.delta("current", "partial").await;
            server.send(json!({"method":"turn/completed","params":{"threadId":THREAD,
                "turn":{"id":"current","status":"failed","error":{"codexErrorInfo":info,"message":"private"}}}})).await;
        });
        assert_eq!(reply.unwrap_err().0, reason);
        assert_eq!(progress.partial, "partial");
    }
}
#[tokio::test]
async fn orchestrator_preserves_project_tools_and_respects_permissions() {
    let (_dir, db, root, id) = crate::files::tests::fixture();
    let mut files = db.file_area(&id).unwrap().unwrap();
    files.bind("test", "codex", Default::default());
    let (link, worker) = crate::chat::team::Link::simulated();
    let mut progress = Progress {
        files: Some(files),
        orchestrator: Some(link),
        ..Default::default()
    };
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let (result, (), ()) = tokio::join!(
        run_with_agents(&mut pipe, &mut progress, true),
        worker,
        async {
            let start = server.receive("thread/start").await;
            let params = &start["params"];
            assert_ne!(params["ephemeral"], true);
            assert!(!params["developerInstructions"]
                .as_str()
                .unwrap()
                .contains("pult-team"));
            assert!(params["dynamicTools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["name"] == "project_exec"));
            server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":params["cwd"]}})).await;
            let turn = server.receive("turn/start").await;
            let input = turn["params"]["input"][0]["text"].as_str().unwrap();
            assert!(input.starts_with("hello"));
            assert!(input.contains("Leader: 5h 68%, 7d 42%"));
            assert!(input.contains("Worker 2: 5h 90%, 7d 60%"));
            assert!(input.contains("heavier tasks"));
            assert!(input.contains("Use Codex subagents throughout"));
            let settings = &turn["params"]["collaborationMode"]["settings"];
            assert_eq!(settings["model"], "test");
            assert_eq!(settings["reasoning_effort"], "medium");
            let role = settings["developer_instructions"].as_str().unwrap();
            assert!(role.contains("pult-team command is enabled"));
            assert!(role.contains("Direct subagents"));
            server
                .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
                .await;
            for (id, tool, args, ok) in [
                (
                    30,
                    "project_write",
                    json!({"path":"leader.txt","content":"leader edit"}),
                    true,
                ),
                (
                    31,
                    "project_exec",
                    json!({"program":"../invalid","cwd":".","args":["--version"]}),
                    false,
                ),
                (
                    32,
                    "project_exec",
                    json!({"program":"pult-team","cwd":".","args":["2","docs"]}),
                    true,
                ),
                (
                    33,
                    "project_exec",
                    json!({"program":"pult-team","cwd":".","args":["approve"]}),
                    true,
                ),
            ] {
                server
                    .send(
                        json!({"method":"item/tool/call","id":id,"params":{"threadId":THREAD,
                "turnId":"current","tool":tool,"arguments":args}}),
                    )
                    .await;
                let mut line = String::new();
                server.0.read_line(&mut line).await.unwrap();
                let reply: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(reply["result"]["success"], ok, "{reply}");
            }
            server.delta("current", "reviewed").await;
            server.end().await;
        }
    );
    assert_eq!(result.unwrap(), "reviewed");
    assert_eq!(
        std::fs::read_to_string(root.join("leader.txt")).unwrap(),
        "leader edit"
    );
}

#[tokio::test(start_paused = true)]
async fn team_protocol_exposes_only_the_private_tools_for_the_role() {
    let (_dir, db, root, id) = crate::files::tests::fixture();
    for writable in [false, true] {
        let copy = tempfile::tempdir().unwrap();
        let mut area = db.file_area(&id).unwrap().unwrap();
        area.bind("test", "codex", Default::default());
        let mut progress = Progress {
            team: Some(crate::chat::team::Tools::new(area, copy.path(), writable).unwrap()),
            ..Default::default()
        };
        let (mut pipe, remote) = Pipe::simulated();
        let mut server = Server(BufReader::new(remote));
        let (result, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
            let start = server.receive("thread/start").await;
            let params = &start["params"];
            assert_eq!(params["ephemeral"], true);
            assert_eq!(params["sandbox"], "read-only");
            let tools = params["dynamicTools"].as_array().unwrap();
            assert_eq!(tools.len(), if writable { 4 } else { 2 });
            assert_eq!(tools.iter().any(|t| t["name"] == "project_write"), writable);
            server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
                "sandbox":{"type":"readOnly"},"cwd":params["cwd"]}})).await;
            server.receive("turn/start").await;
            server
                .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
                .await;
            for (id, tool, ok) in [
                (31, "project_list", true),
                (32, "project_exec", false),
                (33, "project_write", writable),
            ] {
                let path = if tool == "project_list" {
                    "."
                } else {
                    "file.txt"
                };
                server
                    .send(
                        json!({"method":"item/tool/call","id":id,"params":{"threadId":THREAD,
                    "turnId":"current","tool":tool,"arguments":{"path":path,"content":"worker"}}}),
                    )
                    .await;
                let mut line = String::new();
                server.0.read_line(&mut line).await.unwrap();
                let reply: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(reply["result"]["success"], ok, "{reply}");
            }
            server.delta("current", "done").await;
            server.end().await;
        });
        assert_eq!(result.unwrap(), "done");
        assert_eq!(copy.path().join("file.txt").exists(), writable);
        assert!(!root.join("file.txt").exists());
    }
}

#[tokio::test(start_paused = true)]
async fn independent_consultation_uses_a_temporary_thread_without_project_tools() {
    let data = tempfile::tempdir().unwrap();
    let mut cfg = Config::new(
        &crate::domain::Profile {
            id: uuid::Uuid::new_v4().to_string(),
            provider: "codex".into(),
            name: "review".into(),
            enabled: true,
            event_kind: None,
            event_date: None,
        },
        data.path(),
    )
    .unwrap();
    cfg.ephemeral = true;
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let mut progress = Progress::default();
    let generation = Generation {
        model: "separate".into(),
        effort: Some("high".into()),
        service_tier: None,
    };
    let stream = tauri::ipc::Channel::new(|_| Ok(()));
    let mut interrupt = None;
    let (reply, ()) = tokio::join!(
        chat(
            &mut pipe,
            &cfg,
            None,
            "review only",
            &generation,
            &mut interrupt,
            &mut progress,
            &stream
        ),
        async {
            let req = server.receive("thread/start").await;
            let params = &req["params"];
            assert_eq!(params["ephemeral"], true);
            assert_eq!(params["sandbox"], "read-only");
            assert!(params.get("dynamicTools").is_none());
            assert!(params.get("threadId").is_none());
            server
                .send(
                    json!({"id":5,"result":{"thread":{"id":THREAD},"model":"separate",
                "modelProvider":"openai","sandbox":{"type":"readOnly"},"cwd":params["cwd"]}}),
                )
                .await;
            let turn = server.receive("turn/start").await;
            assert_eq!(turn["params"]["input"][0]["text"], "review only");
            assert_eq!(turn["params"]["model"], "separate");
            assert_eq!(turn["params"]["effort"], "high");
            server
                .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
                .await;
            server.delta("current", "result").await;
            server.end().await;
        }
    );
    assert_eq!(reply.unwrap().0, "result");
}

#[tokio::test]
async fn subagent_two_rounds_use_the_parent_project_without_write_access() {
    let (_dir, db, root, id) = crate::files::tests::fixture();
    std::fs::write(root.join("child.txt"), "alpha").unwrap();
    let mut progress = Progress {
        files: db.file_area(&id).unwrap(),
        ..Default::default()
    };
    progress
        .files
        .as_mut()
        .unwrap()
        .bind("test", "codex", Default::default());
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let child = uuid::Uuid::new_v4().to_string();
    let (result, ()) = tokio::join!(run_with_agents(&mut pipe, &mut progress, true), async {
        let start = server.receive("thread/start").await;
        assert!(start["params"]["dynamicTools"].is_array());
        server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":start["params"]["cwd"]}})).await;
        server.receive("turn/start").await;
        server
            .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
        let signal = |kind: &str| {
            json!({"method":"item/completed","params":{"threadId":THREAD,"turnId":"current","item":{
            "type":"subAgentActivity","agentThreadId":child,"agentPath":"/root/check","kind":kind}}})
        };
        for (i, key, turn, tool, success) in [
            (80, &child[..], "a", "project_read", false),
            (81, &child, "a", "project_read", true),
            (82, &child, "a", "project_write", false),
            (83, &child, "b", "project_read", false),
            (84, &child, "a", "project_exec", false),
            (85, &child, "a", "project_read", false),
            (86, &child, "a", "project_read", false),
            (87, &child, "b", "project_read", true),
            (88, THREAD, "current", "project_write", false),
        ] {
            match i {
                81 | 86 => server.send(signal("started")).await,
                85 | 88 => server.send(signal("completed")).await,
                _ => {}
            }
            server.send(json!({"method":"item/tool/call","id":i,"params":{"threadId":key,"turnId":turn,"tool":tool,"arguments":{
                "path":"child.txt","content":"new"}}})).await;
            let mut line = String::new();
            server.0.read_line(&mut line).await.unwrap();
            let reply: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(reply["id"], i);
            if success {
                assert_eq!(reply["result"]["success"], true, "{reply}");
                assert_eq!(reply["result"]["contentItems"][0]["text"], "alpha");
            } else if key == THREAD {
                assert_eq!(reply["result"]["success"], false);
            } else {
                assert_eq!(reply["error"]["code"], -32601);
            }
        }
        server.delta("current", "parent").await;
        server.end().await;
    });
    assert_eq!(result.unwrap(), "parent");
    assert_eq!(
        std::fs::read_to_string(root.join("child.txt")).unwrap(),
        "alpha"
    );
}
#[tokio::test]
async fn verification_failure_is_returned_to_the_active_parent_and_stops_the_batch() {
    use crate::{
        permissions::{Mode, Right},
        providers::checks::{Delegate, Helper},
    };
    let (_dir, db, root, id) = crate::files::tests::fixture();
    // Only the synthetic package in this temporary directory can run.
    std::fs::write(root.join("package.json"),r#"{"private":true,"scripts":{"check":"node -e \"console.log('first ok')\"","test":"node -e \"console.log('error fixture');process.exit(2)\"","build":"node -e \"require('fs').writeFileSync('wrong','1')\""}} "#).unwrap();
    let mut rules = crate::permissions::effective(&db.open().unwrap(), &id).unwrap();
    rules.insert(Right::Build, Mode::Allow);
    db.change_rules(1, Some(&id), Some(&rules)).unwrap();
    let mut progress = Progress {
        files: db.file_area(&id).unwrap(),
        checks: Some(
            Delegate::new(
                Helper::Direct,
                &Default::default(),
                &Account::default(),
                "",
                "",
            )
            .unwrap(),
        ),
        ..Default::default()
    };
    progress
        .files
        .as_mut()
        .unwrap()
        .bind("op", "codex", Default::default());
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let (result, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        let start = server.receive("thread/start").await;
        assert!(!start["params"]["developerInstructions"]
            .as_str()
            .unwrap()
            .contains(crate::providers::checks::RULES));
        server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":start["params"]["cwd"]}})).await;
        let turn = server.receive("turn/start").await;
        let role = turn["params"]["collaborationMode"]["settings"]["developer_instructions"]
            .as_str()
            .unwrap();
        assert!(
            role.contains("Normal project turn") && role.contains(crate::providers::checks::RULES)
        );
        server
            .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
        server.send(json!({"method":"item/tool/call","id":55,"params":{"threadId":THREAD,"turnId":"current","tool":"project_exec",
            "arguments":{"program":"pult-checks","args":["npm:check","npm:test","npm:build"],"cwd":"."}}})).await;
        let mut line = String::new();
        server.0.read_line(&mut line).await.unwrap();
        let result: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(result["id"], 55);
        assert_eq!(result["result"]["success"], false);
        let report: Value = serde_json::from_str(
            result["result"]["contentItems"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(report["returnToMain"], true, "{report}");
        assert_eq!(report["checks"].as_array().unwrap().len(), 2, "{report}");
        assert_eq!(report["checks"][0]["exit"], 0);
        assert_eq!(report["checks"][1]["exit"], 2);
        assert!(report["checks"][1]["evidence"]
            .as_str()
            .unwrap()
            .contains("error fixture"));
        server.delta("current", "parent handles failure").await;
        server.end().await;
    });
    assert_eq!(result.unwrap(), "parent handles failure");
    assert!(!root.join("wrong").exists());
    assert!(
        matches!(&progress.steps[0],Step::Action(a) if a.kind=="subagent" && a.status=="failed")
    );
}

#[tokio::test(start_paused = true)]
async fn memory_tool_only_accepts_current_parent_turn_without_project_access() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch(crate::memory::CREATE).unwrap();
    db.execute("INSERT INTO personal_memory VALUES(1,?1,0)",[json!({"version":"one","epoch":"one","codex":true,"ollama":false,"mode":"review","entries":[]}).to_string()]).unwrap();
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let mut progress = Progress {
        memory: crate::memory::TurnMemory::prepare(&db, "hello", "test", &mut "hello".to_string())
            .unwrap(),
        ..Default::default()
    };
    let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        let start = server.receive("thread/start").await;
        assert_eq!(
            start["params"]["dynamicTools"],
            json!([crate::memory::spec()])
        );
        let rules = start["params"]["developerInstructions"].as_str().unwrap();
        assert!(rules.contains(crate::memory::TOOL));
        assert!(rules.contains("Never access files"));
        server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai","sandbox":{"type":"readOnly"},"cwd":start["params"]["cwd"]}})).await;
        server.receive("turn/start").await;
        server
            .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
        for (i, (thread, turn)) in [("child", "current"), (THREAD, "old"), (THREAD, "current")]
            .iter()
            .enumerate()
        {
            server.send(json!({"method":"item/tool/call","id":90+i,"params":{"threadId":thread,"turnId":turn,"tool":crate::memory::TOOL,"arguments":{"text":"hello"}}})).await;
            let mut line = String::new();
            server.0.read_line(&mut line).await.unwrap();
            let result: Value = serde_json::from_str(&line).unwrap();
            if i < 2 {
                assert_eq!(result["error"]["code"], -32601)
            } else {
                assert_eq!(result["result"]["success"], true)
            }
        }
        server.delta("current", "ok").await;
        server.end().await;
    });
    assert_eq!(reply.unwrap(), "ok");
    assert!(progress.steps.is_empty());
    progress.memory.unwrap().finish(&db).unwrap();
    assert_eq!(
        db.query_row("SELECT pending FROM personal_memory", [], |row| row
            .get::<_, usize>(0))
            .unwrap(),
        1
    );
}

#[tokio::test(start_paused = true)]
async fn native_skill_input_preserves_text_and_project_sandbox() {
    let (mut pipe, remote) = Pipe::simulated();
    let mut server = Server(BufReader::new(remote));
    let skill =
        json!({"type":"skill","name":"demo","path":std::env::temp_dir().join("demo/SKILL.md")});
    let mut progress = Progress {
        skills: vec![skill.clone()],
        ..Progress::default()
    };
    let (reply, ()) = tokio::join!(run(&mut pipe, &mut progress), async {
        let req = server.receive("thread/start").await;
        assert_eq!(req["params"]["sandbox"], "read-only");
        server.send(json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":req["params"]["cwd"]}})).await;
        let turn = server.receive("turn/start").await;
        assert_eq!(
            turn["params"]["input"],
            json!([{"type":"text","text":"hello"},skill])
        );
        assert_eq!(turn["params"]["sandboxPolicy"]["networkAccess"], false);
        server
            .send(json!({"id":6,"result":{"turn":{"id":"current"}}}))
            .await;
        server.delta("current", "ok").await;
        server.end().await;
    });
    assert_eq!(reply.unwrap(), "ok");
}
