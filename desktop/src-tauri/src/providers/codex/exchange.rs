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
        let req = self.receive("thread/start").await;
        self.send(
            json!({"id":5,"result":{"thread":{"id":THREAD},"model":"test","modelProvider":"openai",
            "sandbox":{"type":"readOnly"},"cwd":req["params"]["cwd"]}}),
        )
        .await;
        let turn = self.receive("turn/start").await;
        assert_eq!(turn["params"]["threadId"], THREAD);
        assert_eq!(turn["params"]["serviceTier"], "fast");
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
    let data = tempfile::tempdir().unwrap();
    let profile = crate::domain::Profile {
        id: uuid::Uuid::new_v4().to_string(),
        provider: "codex".into(),
        name: "test".into(),
        enabled: true,
        event_kind: None,
        event_date: None,
    };
    let config = Config::new(&profile, data.path())?;
    let generation = Generation {
        service_tier: Some("fast".into()),
        model: "test".into(),
        effort: Some("ultra".into()),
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
