use super::*;
use std::path::Path;

const OPTIONS: &[&str] = &[
    "model_provider=\"openai\"",
    "sandbox_mode=\"read-only\"",
    "approval_policy=\"on-request\"",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.hooks=false",
    "features.apps=false",
    "features.plugins=false",
    "features.memories=false",
    "features.multi_agent=false",
    "web_search=\"disabled\"",
    "mcp_servers={}",
    "analytics.enabled=false",
    "service_tier=\"default\"",
];
const PROTOCOL: Failure =
    Failure("Codex не подтвердил конфигурацию чата. Обновите данные или проверьте версию CLI.");

fn official(value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    value.as_str().is_some_and(|url| {
        [
            "https://api.openai.com",
            "https://chatgpt.com",
            "https://chat.openai.com",
        ]
        .iter()
        .any(|base| {
            url == *base
                || url
                    .strip_prefix(base)
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    })
}

fn same_dir(actual: &Value, expected: &Path) -> bool {
    actual.as_str().is_some_and(|p| {
        let path = Path::new(p);
        path == expected
            || matches!((path.canonicalize(),expected.canonicalize()),(Ok(a),Ok(b)) if a==b)
    })
}

pub(super) fn account(auth: &Value, usage: &Value) -> Account {
    let user = &auth["account"];
    let tier = user["planType"].as_str().unwrap_or_default();
    if user["type"] != "chatgpt"
        || (auth["userId"].as_str().unwrap_or_default().is_empty()
            && user["email"].as_str().unwrap_or_default().is_empty())
        || !matches!(
            tier,
            "plus"
                | "pro"
                | "prolite"
                | "promax"
                | "team"
                | "business"
                | "enterprise"
                | "edu"
                | "edu_plus"
                | "edu_pro"
                | "go"
                | "self_serve_business_prolite"
        )
    {
        return Account::blocked(BILLING);
    }
    let snapshot = usage["rateLimitsByLimitId"]
        .get("codex")
        .filter(|v| v.is_object())
        .unwrap_or(&usage["rateLimits"]);
    let windows = ["primary", "secondary"]
        .iter()
        .filter_map(|&key| {
            let w = &snapshot[key];
            let label = match w["windowDurationMins"].as_i64() {
                Some(10080) => "Неделя".into(),
                Some(m) if m % 60 == 0 => format!("{} ч", m / 60),
                Some(m) => format!("{m} мин"),
                None => if key == "primary" {
                    "Основной"
                } else {
                    "Второй"
                }
                .into(),
            };
            Window::new(label, &w["usedPercent"], w["resetsAt"].as_i64())
        })
        .collect();
    let mut status = Account {
        identity: digest(
            &json!([
                "codex",
                auth["userId"],
                user["email"],
                user["workspaceName"],
                usage["accountId"]
            ])
            .to_string(),
        ),
        plan: tier.into(),
        user: user["email"].as_str().unwrap_or_default().into(),
        space: user["workspaceName"].as_str().unwrap_or_default().into(),
        checked_at: now(),
        windows,
        ..Default::default()
    };
    status.quota(
        if snapshot["spendControlReached"] == true || !snapshot["rateLimitReachedType"].is_null() {
            Some(false)
        } else {
            usage["ordinaryUsageAllowed"].as_bool()
        },
    );
    status
}

async fn rpc(pipe: &mut Pipe, id: u32, method: &str, params: Value, err: Failure) -> Result<Value> {
    pipe.write(json!({"id":id,"method":method,"params":params}))
        .await?;
    loop {
        let message = pipe.read().await?;
        if message["id"] == id {
            if !message["error"].is_null() {
                return Err(err);
            }
            return Ok(message["result"].clone());
        }
    }
}

pub(super) fn model_list(page: &Value) -> Vec<Model> {
    page["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["hidden"] != true)
        .filter_map(|row| {
            let id = row["model"].as_str().filter(|s| !s.is_empty())?;
            let efforts: Vec<String> = row["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|e| e["reasoningEffort"].as_str().map(str::to_owned))
                .collect();
            let preferred = row["defaultReasoningEffort"]
                .as_str()
                .map(str::to_owned)
                .filter(|s| efforts.contains(s))
                .or_else(|| efforts.first().cloned());
            Some(Model {
                id: id.into(),
                label: row["displayName"].as_str().unwrap_or(id).into(),
                default: row["isDefault"] == true,
                efforts,
                preferred,
            })
        })
        .collect()
}

async fn models(pipe: &mut Pipe) -> Result<Vec<Model>> {
    let mut list = Vec::new();
    let mut cursor = Value::Null;
    for id in 10..42 {
        let page = rpc(
            pipe,
            id,
            "model/list",
            json!({"limit":100,"includeHidden":false,"cursor":cursor}),
            PROTOCOL,
        )
        .await?;
        list.extend(model_list(&page));
        let next = &page["nextCursor"];
        if !next.is_string() || next == &cursor {
            break;
        }
        cursor = next.clone();
    }
    Ok(list)
}

pub(super) async fn connect(
    config: &Config,
    servers: &[String],
    sending: bool,
) -> Result<(Option<Pipe>, Account)> {
    let mut args = vec!["app-server".into(), "--listen".into(), "stdio://".into()];
    for item in OPTIONS.iter().map(|s| s.to_string()).chain(
        servers
            .iter()
            .map(|s| format!("mcp_servers.{s}.enabled=false")),
    ) {
        args.extend(["-c".into(), item]);
    }
    let mut pipe = config.launch(&args)?;
    let init = rpc(
        &mut pipe,
        1,
        "initialize",
        json!({"clientInfo":{"name":"pult","title":"Пульт","version":env!("CARGO_PKG_VERSION")}}),
        PROTOCOL,
    )
    .await?;
    if !same_dir(&init["codexHome"], &config.dir) {
        return Err(PROTOCOL);
    }
    pipe.write(json!({"method":"initialized","params":{}}))
        .await?;
    let result = rpc(
        &mut pipe,
        2,
        "config/read",
        json!({"includeLayers":false}),
        PROTOCOL,
    )
    .await?;
    let cfg = &result["config"];
    if cfg["model_provider"] != "openai"
        || !official(&cfg["openai_base_url"])
        || !official(&cfg["chatgpt_base_url"])
    {
        return Err(PROTOCOL);
    }
    let mut names = vec![];
    if let Some(map) = cfg["mcp_servers"].as_object() {
        for (key, value) in map {
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                || (sending && value["enabled"] != false)
            {
                return Err(PROTOCOL);
            }
            names.push(key.to_owned());
        }
    }
    if sending
        && ["shell_tool", "unified_exec", "hooks", "apps", "plugins"]
            .iter()
            .any(|&k| cfg["features"][k] != false)
    {
        return Err(PROTOCOL);
    }
    let auth = rpc(
        &mut pipe,
        3,
        "account/read",
        json!({"refreshToken":false}),
        PROTOCOL,
    )
    .await?;
    // A missing field is not evidence that the CLI is signed out.
    let account_info = auth.get("account").ok_or(PROTOCOL)?;
    let mut status = if account_info.is_null() {
        Account::login(config)
    } else if auth["account"]["type"] == "chatgpt" {
        let usage = rpc(
            &mut pipe,
            4,
            "account/rateLimits/read",
            json!({"excludeResetCreditDetails":true}),
            Failure(NO_USAGE),
        )
        .await?;
        account(&auth, &usage)
    } else {
        Account::blocked(BILLING)
    };
    if status.ready {
        status.models = models(&mut pipe).await.unwrap_or_default();
        if status.models.is_empty() {
            status.ready = false;
            status.reason =
                "Codex не вернул список моделей. Обновите CLI и повторите проверку.".into();
        }
    }
    status.servers = names;
    Ok((Some(pipe), status))
}

pub(super) async fn chat(
    pipe: &mut Pipe,
    config: &Config,
    session: Option<&str>,
    prompt: &str,
    generation: &Generation,
    interrupt: &mut Option<Value>,
    delta: &mut (impl FnMut(&str) -> Result<()> + Send),
) -> Result<(String, String)> {
    let mut params = json!({"sandbox":"read-only","approvalPolicy":"on-request","cwd":config.cwd,"modelProvider":"openai","developerInstructions":process::RULES});
    params["model"] = json!(generation.model);
    let result = if let Some(id) = session {
        params["threadId"] = json!(id);
        params["excludeTurns"] = json!(true);
        rpc(pipe, 5, "thread/resume", params, STALE).await?
    } else {
        rpc(pipe, 5, "thread/start", params, PROTOCOL).await?
    };
    let thread = result["thread"]["id"]
        .as_str()
        .filter(|s| valid_id(s))
        .ok_or(STALE)?;
    if session.is_some_and(|s| s != thread) {
        return Err(STALE);
    }
    if result["model"] != generation.model {
        return Err(Failure(
            "Codex не подтвердил выбранную модель. Обновите список.",
        ));
    }
    if result["modelProvider"] != "openai"
        || result["sandbox"]["type"] != "readOnly"
        || result["sandbox"]["networkAccess"] == true
        || !same_dir(&result["cwd"], &config.cwd)
    {
        return Err(PROTOCOL);
    }
    pipe.write(json!({"id":6,"method":"turn/start","params":{"threadId":thread,"model":generation.model,"effort":generation.effort,
        "input":[{"type":"text","text":prompt}],"sandboxPolicy":{"type":"readOnly","networkAccess":false},
        "approvalPolicy":"on-request"}})).await?;
    let mut answer = String::new();
    let mut final_text = String::new();
    let mut turn = Value::Null;
    loop {
        let msg = pipe.read().await?;
        if msg["id"] == 6 {
            if !msg["result"]["turn"]["id"].is_string() {
                return Err(INCOMPLETE);
            }
            turn = msg["result"]["turn"]["id"].clone();
            *interrupt = Some(
                json!({"id":7,"method":"turn/interrupt","params":{"threadId":thread,"turnId":turn}}),
            );
            continue;
        }
        let p = &msg["params"];
        if p["threadId"] != thread
            || (!turn.is_null() && !p["turnId"].is_null() && p["turnId"] != turn)
        {
            continue;
        }
        match msg["method"].as_str().unwrap_or_default() {
            "item/agentMessage/delta" => {
                let part = p["delta"].as_str().ok_or(INCOMPLETE)?;
                answer.push_str(part);
                delta(part)?;
            }
            "item/completed" if p["item"]["type"] == "agentMessage" => {
                final_text = p["item"]["text"].as_str().unwrap_or_default().to_owned();
            }
            "turn/completed" if turn.is_null() || p["turn"]["id"] == turn => {
                if p["turn"]["status"] != "completed" {
                    return Err(INCOMPLETE);
                }
                if !final_text.is_empty() {
                    answer = final_text
                }
                if answer.trim().is_empty() {
                    return Err(INCOMPLETE);
                }
                return Ok((answer, thread.to_owned()));
            }
            _ => {}
        }
    }
}

fn device_code(result: &Value) -> Result<&str> {
    if result["type"] != "chatgptDeviceCode"
        || result["verificationUrl"] != crate::codex_web::DEVICE
    {
        return Err(PROTOCOL);
    }
    result["userCode"]
        .as_str()
        .filter(|code| {
            (6..=32).contains(&code.len())
                && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .ok_or(PROTOCOL)
}

pub async fn device_login(
    config: &Config,
    servers: &[String],
    link: tauri::ipc::Channel<String>,
) -> Result<()> {
    const FAILED: Failure = Failure("Не удалось подтвердить устройство. Проверьте версию Codex CLI и разрешение на вход по коду в настройках безопасности ChatGPT.");
    let (pipe, status) = connect(config, servers, false).await?;
    if !status.requires_login() {
        return Err(MISMATCH);
    }
    let mut pipe = pipe.ok_or(FAILED)?;
    let result = rpc(
        &mut pipe,
        5,
        "account/login/start",
        json!({"type":"chatgptDeviceCode"}),
        FAILED,
    )
    .await?;
    let login = result["loginId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or(FAILED)?;
    link.send(device_code(&result)?.to_owned())
        .map_err(|_| FAILED)?;
    loop {
        let msg = pipe.read().await?;
        if msg["method"] == "account/login/completed" && msg["params"]["loginId"] == login {
            if msg["params"]["success"] != true {
                return Err(FAILED);
            }
            pipe.finish().await;
            return Ok(());
        }
    }
}

#[test]
fn device_login_only_accepts_the_official_verification_page_and_a_short_code() {
    let valid = json!({"type":"chatgptDeviceCode","verificationUrl":"https://auth.openai.com/codex/device","userCode":"TEST-1234"});
    assert_eq!(device_code(&valid).unwrap(), "TEST-1234");
    for (field, value) in [
        ("type", "chatgpt"),
        ("verificationUrl", "https://example.org/codex/device"),
        (
            "verificationUrl",
            "https://auth.openai.com/codex/device?code=example",
        ),
        ("userCode", ""),
        ("userCode", "invalid code"),
    ] {
        let mut invalid = valid.clone();
        invalid[field] = json!(value);
        assert!(device_code(&invalid).is_err());
    }
}
