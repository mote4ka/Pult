//! Text-only, loopback-only Ollama. No configurable hosts, CLI secrets or downloads.
use crate::{
    chat::Runtime,
    domain::{Failure, Result},
    storage::Store,
};
use reqwest::{redirect::Policy, Client, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{ipc::Channel, State};

const BASE: &str = "http://127.0.0.1:11434/api";
const INVALID: Failure = Failure("Некорректный ответ Ollama.");
const OFFLINE: Failure = Failure("Запустите Ollama на 127.0.0.1:11434 и обновите список.");
const CHANGED: Failure =
    Failure("Модель недоступна или изменилась. Обновите список и выберите её заново.");
const LARGE: Failure = Failure("Превышен размер ответа Ollama.");
const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Model {
    pub(crate) name: String,
    digest: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    role: String,
    content: String,
}

fn client() -> Result<Client> {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| OFFLINE)
}

fn network(e: reqwest::Error) -> Failure {
    if e.is_timeout() {
        Failure("Истекло время ожидания Ollama.")
    } else {
        OFFLINE
    }
}

async fn checked(request: reqwest::RequestBuilder) -> Result<Response> {
    let response = request.send().await.map_err(network)?;
    match response.status().as_u16() {
        200 => Ok(response),
        404 => Err(CHANGED),
        _ => Err(Failure(
            "Ollama отклонила запрос. Проверьте версию сервера, модель и свободную память.",
        )),
    }
}

async fn metadata(request: reqwest::RequestBuilder) -> Result<Value> {
    let mut res = checked(request.timeout(Duration::from_secs(10))).await?;
    let mut buffer = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(network)? {
        if buffer.len() + bytes.len() > LIMIT {
            return Err(LARGE);
        }
        buffer.extend_from_slice(&bytes);
    }
    serde_json::from_slice(&buffer).map_err(|_| INVALID)
}

fn local(info: &Value) -> bool {
    info["remote_host"].is_null()
        && info["remote_model"].is_null()
        && info["details"]["format"] == "gguf"
        && (info["capabilities"].is_null()
            || info["capabilities"]
                .as_array()
                .is_some_and(|items| items.iter().any(|entry| entry == "completion")))
}

pub(crate) fn local_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && !name.to_ascii_lowercase().contains("cloud")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/_:.-".contains(&c))
}

pub(crate) fn valid_digest(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit())
}

fn candidate(tag: &Value) -> Option<Model> {
    let name = tag["name"].as_str()?;
    let digest = tag["digest"].as_str()?;
    (local(tag) && local_name(name) && valid_digest(digest)).then(|| Model {
        name: name.into(),
        digest: digest.into(),
    })
}

async fn tags(http: &Client) -> Result<Vec<Model>> {
    let data = metadata(http.get(format!("{BASE}/tags"))).await?;
    Ok(data["models"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .filter_map(candidate)
        .collect())
}

#[tauri::command]
pub async fn ollama_models() -> Result<Vec<Model>> {
    tags(&client()?).await
}

fn frame(
    line: &[u8],
    name: &str,
    answer: &mut String,
    emit: &mut impl FnMut(&str) -> Result<()>,
    tokens: &mut Option<i64>,
) -> Result<bool> {
    let data: Value = serde_json::from_slice(line).map_err(|_| INVALID)?;
    if !data["error"].is_null() || data["model"] != name || data["message"]["role"] != "assistant" {
        return Err(INVALID);
    }
    let done = data["done"].as_bool().ok_or(INVALID)?;
    let delta = data["message"]["content"].as_str().ok_or(INVALID)?;
    if answer.len() + delta.len() > 128 * 1024 {
        return Err(LARGE);
    }
    if !delta.is_empty() {
        emit(delta)?;
        answer.push_str(delta);
    }
    if done {
        *tokens = data["prompt_eval_count"]
            .as_i64()
            .filter(|v| *v >= 0)
            .and_then(|input| input.checked_add(data["eval_count"].as_i64().filter(|v| *v >= 0)?));
    }
    if done && answer.trim().is_empty() {
        return Err(Failure("Ollama вернула пустой ответ."));
    }
    Ok(done)
}

fn payload(model: &Model, messages: &[Message], economy: bool, draft_plan: bool) -> Value {
    let mut body = json!({
        "model":model.name, "messages":messages, "stream":true, "options":{"num_predict":1024}
    });
    if economy {
        // Unload immediately after generating. This affects only the requested
        // model, and never starts a second inference just to stop an idle one.
        body["keep_alive"] = json!(0);
        body["options"] = json!({"num_ctx":4096,"num_predict":512,"num_thread":2});
    }
    if draft_plan {
        body["format"] = serde_json::from_str(include_str!("plan.schema.json"))
            .expect("valid bundled plan schema");
        body["options"]["temperature"] = json!(0);
    }
    body
}

#[allow(clippy::too_many_arguments)]
async fn generate(
    model: Model,
    economy: bool,
    draft_plan: bool,
    messages: Vec<Message>,
    memory: Option<(&Store, &crate::memory::Selection)>,
    format: Option<Value>,
    tokens: &mut Option<i64>,
    mut emit: impl FnMut(&str) -> Result<()>,
) -> Result<String> {
    if messages.len() > 13
        || messages.len().is_multiple_of(2)
        || messages.iter().map(|m| m.content.len()).sum::<usize>() > 128 * 1024
        || messages.iter().enumerate().any(|(i, m)| {
            m.content.trim().is_empty() || m.role != if i % 2 == 0 { "user" } else { "assistant" }
        })
    {
        return Err(Failure("Проверьте сообщения. Лимит запроса 128 КБ."));
    }
    let http = client()?;
    if !tags(&http).await?.contains(&model) {
        return Err(CHANGED);
    }
    let info = metadata(
        http.post(format!("{BASE}/show"))
            .json(&json!({"model":model.name})),
    )
    .await?;
    if !local(&info)
        || info["model_info"]["general.architecture"]
            .as_str()
            .is_none_or(str::is_empty)
    {
        return Err(Failure("Не удалось подтвердить локальные веса Ollama."));
    }
    if let Some((db, selection)) = memory {
        if selection.model != model.name || messages.len() != 1 {
            return Err(CHANGED);
        }
        selection.verify(&db.open()?, &selection.project, Some(&messages[0].content))?;
    }
    let mut request = payload(&model, &messages, economy, draft_plan);
    if let Some(schema) = format {
        request["format"] = schema;
        request["options"]["temperature"] = json!(0);
    }
    let mut res = checked(http.post(format!("{BASE}/chat")).json(&request)).await?;
    let mut answer = String::new();
    let mut total = 0;
    let mut buffer = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(network)? {
        total += bytes.len();
        if total > LIMIT {
            return Err(LARGE);
        }
        for part in bytes.split_inclusive(|c| *c == b'\n') {
            buffer.extend_from_slice(part);
            if buffer.last() == Some(&b'\n') {
                if !buffer.trim_ascii().is_empty()
                    && frame(&buffer, &model.name, &mut answer, &mut emit, tokens)?
                {
                    return Ok(answer);
                }
                buffer.clear();
            }
        }
    }
    if !buffer.trim_ascii().is_empty()
        && frame(&buffer, &model.name, &mut answer, &mut emit, tokens)?
    {
        return Ok(answer);
    }
    Err(Failure("Ollama прервала ответ до завершения."))
}

pub(crate) async fn plan(
    model: Model,
    text: &str,
    names: &[&str],
    review: bool,
    tokens: &mut Option<i64>,
) -> Result<String> {
    generate(
        model,
        true,
        false,
        vec![Message {
            role: "user".into(),
            content: text.into(),
        }],
        None,
        Some(if review {
            json!({"type":"object","properties":{"decision":{"enum":["continue","handoff"]}},
                "required":["decision"],"additionalProperties":false})
        } else {json!({"type":"object","properties":{"run":{"type":"array","items":{"type":"string","enum":names},
            "minItems":names.len(),"maxItems":names.len()}},"required":["run"],"additionalProperties":false})}),
        tokens,
        |_| Ok(()),
    )
    .await
}

/// Stateless, text-only worker. Deliberately bypasses chat memory, skills,
/// attachments, tools and remote providers: only the reviewed text is sent.
pub(crate) async fn consult(model: Model, text: &str, tokens: &mut Option<i64>) -> Result<String> {
    generate(
        model,
        true,
        false,
        vec![Message {
            role: "user".into(),
            content: text.into(),
        }],
        None,
        None,
        tokens,
        |_| Ok(()),
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ollama_chat(
    store: State<'_, Store>,
    runtime: State<'_, Runtime>,
    operation: String,
    model: Model,
    messages: Vec<Message>,
    stream: Channel<String>,
    economy: Option<bool>,
    memory: Option<crate::memory::Selection>,
    group: Option<crate::chat::LocalGroup>,
    draft_plan: Option<bool>,
    plan_run: Option<(String, String)>,
    personal: Option<bool>,
) -> Result<String> {
    if let (Some((project, _)), Some(selection)) = (&plan_run, &memory) {
        selection.verify_project(project)?;
    }
    if personal.unwrap_or(false)
        && (memory.is_some() || group.is_some() || plan_run.is_some() || draft_plan == Some(true))
    {
        return Err(INVALID);
    }
    let _lease = plan_run
        .map(|(project, token)| runtime.plans.hold(&token, &project))
        .transpose()?;
    let planning = draft_plan.unwrap_or(false);
    if planning && (messages.len() != 1 || memory.is_some() || group.is_some()) {
        return Err(INVALID);
    }
    let _active = store.activity(false)?;
    let (_guard, stop) = runtime.register_local(&operation, group)?;
    let mut messages = messages;
    if let Some(last) = messages
        .last_mut()
        .filter(|m| m.role == "user" && !m.content.trim().is_empty())
    {
        let data = store.file.parent().ok_or(INVALID)?;
        let skills = crate::library::local_context(data, &last.content)?;
        last.content.insert_str(0, &skills);
        if personal.unwrap_or(false) {
            last.content
                .insert_str(0, &crate::personal_memory::ollama_context(&store.open()?)?);
        }
    }
    let mut tokens = None;
    tokio::select! {
        biased;
        _=stop=>Err(Failure("Запрос остановлен.")),
        reply=generate(model,economy.unwrap_or(true),planning,messages,memory.as_ref().map(|m|(store.inner(),m)),None,&mut tokens,|delta|stream.send(delta.into()).map_err(|_|Failure("Окно закрыто.")))=>reply,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn economy_limits_inference_and_unloads_the_requested_model() {
        let m = Model {
            name: "qwen".into(),
            digest: "a".repeat(64),
        };
        let low = payload(&m, &[], true, false);
        assert_eq!(low["keep_alive"], 0);
        assert_eq!(low["options"]["num_thread"], 2);
        assert_eq!(low["options"]["num_ctx"], 4096);
        assert_eq!(low["options"]["num_predict"], 512);
        let regular = payload(&m, &[], false, false);
        assert!(regular.get("keep_alive").is_none());
        assert_eq!(regular["options"]["num_predict"], 1024);
        assert!(regular.get("format").is_none());
        let draft = payload(&m, &[], true, true);
        assert_eq!(
            draft["format"]["required"],
            json!(["approach", "checks", "summary"])
        );
        assert_eq!(draft["options"]["temperature"], 0);
        assert_eq!(draft["keep_alive"], 0);
    }

    #[test]
    fn reject_remote_tags_and_unverified_weights() {
        let mut item =
            json!({"name":"test:1b","digest":"f".repeat(64),"details":{"format":"gguf"}});
        assert!(candidate(&item).is_some());
        item["remote_host"] = json!("https://example.org");
        assert!(candidate(&item).is_none());
        item["remote_host"] = Value::Null;
        item["name"] = json!("test:cloud");
        assert!(candidate(&item).is_none());
        item["name"] = json!("test");
        item["digest"] = json!("short");
        assert!(candidate(&item).is_none());
        assert!(!local(
            &json!({"remote_model":"other","details":{"format":"gguf"}})
        ));
    }
    #[test]
    fn validates_stream_and_model() {
        let mut out = String::new();
        let mut tokens = None;
        let data =
            json!({"model":"m","message":{"role":"assistant","content":"Привет"},"done":true,"prompt_eval_count":17,"eval_count":9})
                .to_string();
        assert!(frame(
            data.as_bytes(),
            "other",
            &mut out,
            &mut |_| Ok(()),
            &mut tokens
        )
        .is_err());
        assert!(frame(b"{}", "m", &mut out, &mut |_| Ok(()), &mut tokens).is_err());
        assert!(frame(data.as_bytes(), "m", &mut out, &mut |_| Ok(()), &mut tokens).unwrap());
        assert_eq!(out, "Привет");
        assert_eq!(tokens, Some(26));
    }
    #[tokio::test]
    #[ignore = "requires installed local Qwen and DeepSeek models"]
    async fn local_consultation_reaches_both_model_families() {
        let models = ollama_models().await.unwrap();
        for family in ["qwen", "deepseek"] {
            let model = models
                .iter()
                .find(|m| m.name.to_lowercase().contains(family))
                .unwrap();
            let mut tokens = None;
            let result = consult(model.clone(), "Answer only: what is 2 + 2?", &mut tokens)
                .await
                .unwrap();
            assert!(result.contains('4'));
            assert!(tokens.is_some_and(|n| n > 0));
        }
    }

    #[tokio::test]
    #[ignore = "requires local qwen2.5:1.5b"]
    async fn live_ollama() {
        let model = ollama_models()
            .await
            .unwrap()
            .into_iter()
            .find(|m| m.name == "qwen2.5:1.5b")
            .unwrap();
        let mut received = String::new();
        let text = generate(
            model,
            true,
            false,
            vec![Message {
                role: "user".into(),
                content: "Сколько будет 2 + 2? Ответь одной цифрой.".into(),
            }],
            None,
            None,
            &mut None,
            |delta| {
                received.push_str(delta);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(text, received);
        assert!(text.contains('4'));
    }
}
