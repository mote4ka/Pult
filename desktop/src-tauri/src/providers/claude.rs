use super::*;
use chrono::DateTime;

const PROTOCOL: Failure =
    Failure("Claude Code не подтвердил режим подписки. Проверьте вход и версию клиента.");

pub(super) fn account(auth: &Value) -> Account {
    let plan = auth["subscriptionType"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let user = auth["email"].as_str().unwrap_or_default();
    if auth["loggedIn"] != true
        || auth["authMethod"] != "claude.ai"
        || auth["apiProvider"] != "firstParty"
        || user.is_empty()
        || !matches!(
            plan.as_str(),
            "pro" | "max" | "ultra" | "team" | "enterprise"
        )
    {
        return Account::blocked(BILLING);
    }
    Account {
        identity: digest(&json!(["claude", user, auth["orgId"]]).to_string()),
        user: user.into(),
        plan,
        space: auth["orgName"].as_str().unwrap_or_default().into(),
        checked_at: now(),
        ..Default::default()
    }
}

pub(super) fn limits(status: &mut Account, usage: &Value) {
    let limits = &usage["rate_limits"];
    for (key, label) in [
        ("five_hour", "5 ч"),
        ("seven_day", "Неделя"),
        ("seven_day_oauth_apps", "Приложения · 7 д"),
        ("seven_day_opus", "Opus · 7 д"),
        ("seven_day_sonnet", "Sonnet · 7 д"),
    ] {
        let w = &limits[key];
        let reset = w["resets_at"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|date| date.timestamp());
        if let Some(window) = Window::new(label.into(), &w["utilization"], reset) {
            status.windows.push(window)
        }
    }
    let known = usage["rate_limits_available"] == true
        && status
            .windows
            .iter()
            .any(|w| matches!(w.label.as_str(), "5 ч" | "Неделя"));
    status.quota(known.then_some(true));
}

async fn control(pipe: &mut Pipe, id: &str, request: Value) -> Result<Value> {
    pipe.write(json!({"type":"control_request","request_id":id,"request":request}))
        .await?;
    loop {
        let msg = pipe.read().await?;
        let body = &msg["response"];
        if msg["type"] == "control_response" && body["request_id"] == id {
            if body["subtype"] != "success" {
                return Err(PROTOCOL);
            }
            return Ok(body["response"].clone());
        }
        if msg["type"] == "result" {
            return Err(PROTOCOL);
        }
    }
}

pub(super) async fn connect(
    config: &Config,
    sending: bool,
    session: Option<&str>,
) -> Result<(Option<Pipe>, Account)> {
    let auth = config.claude_auth().await?;
    if auth["loggedIn"] == false {
        return Ok((None, Account::login(config)));
    }
    let mut status = account(&auth);
    if status.identity.is_empty() {
        return Ok((None, status));
    }
    let mut args = vec![
        "-p",
        "--restricted",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--tools",
        "",
        "--disable-slash-commands",
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
        "--system-prompt",
        process::RULES,
    ];
    if !sending {
        args.push("--no-session-persistence")
    }
    if let Some(id) = session {
        args.extend(["--resume", id])
    }
    let mut pipe = config.launch(&args.into_iter().map(String::from).collect::<Vec<_>>())?;
    let init = control(&mut pipe, "1", json!({"subtype":"initialize"})).await?;
    let active = &init["account"];
    if active["email"] != status.user
        || active["apiProvider"] != "firstParty"
        || active["apiKeySource"]
            .as_str()
            .is_some_and(|s| s != "none" && !s.is_empty())
    {
        return Err(PROTOCOL);
    }
    let usage = control(
        &mut pipe,
        "2",
        json!({"subtype":"get_usage","skip_behaviors":true}),
    )
    .await
    .unwrap_or_default();
    limits(&mut status, &usage);
    Ok((Some(pipe), status))
}

pub(super) async fn chat(
    pipe: &mut Pipe,
    session: Option<&str>,
    prompt: &str,
    delta: &mut (impl FnMut(&str) -> Result<()> + Send),
) -> Result<(String, String)> {
    pipe.write(json!({"type":"user","message":{"role":"user","content":prompt}}))
        .await?;
    let mut answer = String::new();
    loop {
        let msg = pipe.read().await?;
        if let (Some(expected), Some(actual)) = (session, msg["session_id"].as_str()) {
            if expected != actual {
                return Err(STALE);
            }
        }
        match msg["type"].as_str() {
            Some("stream_event") if msg["event"]["delta"]["type"] == "text_delta" => {
                let part = msg["event"]["delta"]["text"].as_str().ok_or(INCOMPLETE)?;
                delta(part)?;
                answer.push_str(part)
            }
            Some("result") => {
                if msg["subtype"] != "success" || msg["is_error"] == true {
                    return Err(INCOMPLETE);
                }
                let id = msg["session_id"]
                    .as_str()
                    .filter(|s| valid_id(s))
                    .ok_or(STALE)?;
                if let Some(text) = msg["result"].as_str() {
                    answer = text.to_owned()
                }
                if answer.trim().is_empty() {
                    return Err(INCOMPLETE);
                }
                return Ok((answer, id.into()));
            }
            _ => {}
        }
    }
}
