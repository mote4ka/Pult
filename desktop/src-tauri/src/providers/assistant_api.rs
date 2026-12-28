//! Only fixed HTTPS endpoints. Keys stay in memory and, for a detached
//! request, cross the one-shot private bootstrap pipe to that worker.
use crate::{
    deepseek,
    domain::{Failure, Result},
};
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use uuid::Uuid;

const CHANGED: Failure = Failure("Assistant connection changed. Select the model again.");
const OFFLINE: Failure = Failure("Assistant API connection failed.");
const INVALID: Failure = Failure("Unexpected assistant API response.");
const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Api {
    DeepSeek,
    Claude,
    Gemini,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Connection {
    pub id: String,
    models: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Ticket {
    api: Api,
    info: Connection,
    key: String,
}

#[derive(Default)]
pub(crate) struct Accounts(Mutex<HashMap<Api, Ticket>>);
impl Accounts {
    pub fn resolve(&self, api: Api, connection: &str, model: &str) -> Result<Ticket> {
        self.0
            .lock()
            .map_err(|_| CHANGED)?
            .get(&api)
            .filter(|t| t.info.id == connection && t.info.models.iter().any(|m| m == model))
            .cloned()
            .ok_or(CHANGED)
    }
    pub fn attach(&self, t: Ticket) -> Result<()> {
        self.0.lock().map_err(|_| CHANGED)?.insert(t.api, t);
        Ok(())
    }
}

impl Api {
    fn base(self) -> &'static str {
        match self {
            Self::DeepSeek => "https://api.deepseek.com",
            Self::Claude => "https://api.anthropic.com/v1",
            Self::Gemini => "https://generativelanguage.googleapis.com/v1beta",
        }
    }
    fn client(self, key: &str) -> Result<Client> {
        use reqwest::header::{HeaderMap, HeaderValue};
        if !(8..=512).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Failure("Check the API key."));
        }
        let mut headers = HeaderMap::new();
        let (header, raw) = match self {
            Self::DeepSeek => ("authorization", format!("Bearer {key}")),
            Self::Claude => {
                headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
                ("x-api-key", key.to_owned())
            }
            Self::Gemini => ("x-goog-api-key", key.to_owned()),
        };
        let mut value = HeaderValue::from_str(&raw).map_err(|_| INVALID)?;
        value.set_sensitive(true);
        headers.insert(header, value);
        Client::builder()
            .default_headers(headers)
            .redirect(Policy::none())
            .https_only(true)
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|_| OFFLINE)
    }

    fn catalogue(self, data: &Value) -> Result<Vec<String>> {
        if self == Self::DeepSeek {
            return deepseek::catalogue(data);
        }
        let mut list = vec![];
        let key = if self == Self::Claude {
            "data"
        } else {
            "models"
        };
        for model in data[key].as_array().ok_or(INVALID)? {
            let name = if self == Self::Claude {
                model["id"].as_str()
            } else if model["supportedGenerationMethods"]
                .as_array()
                .is_some_and(|items| items.iter().any(|m| m == "generateContent"))
            {
                model["name"]
                    .as_str()
                    .and_then(|n| n.strip_prefix("models/"))
            } else {
                None
            };
            if let Some(name) = name.filter(|s| valid_name(s)) {
                list.push(name.to_owned());
            }
        }
        if list.is_empty() {
            return Err(INVALID);
        }
        Ok(list)
    }

    fn tokens(self, data: &Value) -> Option<i64> {
        let usage = &data["usage"];
        let count = match self {
            Self::DeepSeek => usage["total_tokens"].as_i64()?,
            Self::Gemini => data["usageMetadata"]["totalTokenCount"].as_i64()?,
            Self::Claude => {
                let mut n = 0i64;
                for field in [
                    "input_tokens",
                    "output_tokens",
                    "cache_creation_input_tokens",
                    "cache_read_input_tokens",
                ] {
                    if usage[field].is_null() && field.starts_with("cache_") {
                        continue;
                    }
                    n = n.checked_add(usage[field].as_i64().filter(|v| *v >= 0)?)?;
                }
                n
            }
        };
        (count >= 0).then_some(count)
    }

    fn answer(self, data: &Value) -> Result<String> {
        let answer = match self {
            Self::DeepSeek => return deepseek::answer(data),
            Self::Claude if data["stop_reason"] == "end_turn" => data["content"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .filter(|v| v["type"] == "text")
                .filter_map(|v| v["text"].as_str())
                .collect::<String>(),
            Self::Gemini if data["candidates"][0]["finishReason"] == "STOP" => data["candidates"]
                [0]["content"]["parts"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .filter(|v| v["thought"] != true)
                .filter_map(|v| v["text"].as_str())
                .collect(),
            _ => return Err(INVALID),
        };
        if answer.trim().is_empty() || answer.len() > 65536 {
            return Err(INVALID);
        }
        Ok(answer)
    }
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        && s != "."
        && s != ".."
}
fn check(code: u16) -> Result<()> {
    match code {
        200 => Ok(()),
        401 | 403 => Err(Failure("Assistant API rejected the API key.")),
        402 => Err(Failure("Insufficient API balance.")),
        429 => Err(Failure("Assistant API rate limit reached.")),
        500..=599 => Err(Failure("Assistant API is temporarily unavailable.")),
        _ => Err(Failure(
            "Assistant API rejected the request. Check the model and text length.",
        )),
    }
}

async fn response(request: RequestBuilder) -> Result<Value> {
    let mut res = request.send().await.map_err(|_| OFFLINE)?;
    check(res.status().as_u16())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| OFFLINE)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(INVALID);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID)
}

#[tauri::command]
pub(crate) async fn assistant_connection(
    runtime: tauri::State<'_, crate::chat::Runtime>,
    api: Api,
    key: Option<String>,
    disconnect: Option<bool>,
) -> Result<Option<Connection>> {
    let accounts = &runtime.assistants;
    if disconnect == Some(true) {
        accounts.0.lock().map_err(|_| CHANGED)?.remove(&api);
    } else if let Some(key) = key {
        let key = key.trim().to_string();
        let http = api.client(&key)?;
        let url = format!(
            "{}/models{}",
            api.base(),
            match api {
                Api::Claude => "?limit=100",
                Api::Gemini => "?pageSize=100",
                _ => "",
            }
        );
        let data = response(http.get(url).timeout(Duration::from_secs(20))).await?;
        let info = Connection {
            id: Uuid::new_v4().to_string(),
            models: api.catalogue(&data)?,
        };
        accounts.attach(Ticket { api, info, key })?;
    }
    let info = accounts
        .0
        .lock()
        .map_err(|_| CHANGED)?
        .get(&api)
        .map(|t| t.info.clone());
    Ok(info)
}

impl Ticket {
    pub async fn ask(&self, model: &str, text: &str, tokens: &mut Option<i64>) -> Result<String> {
        if !valid_name(model) || !self.info.models.iter().any(|m| m == model) {
            return Err(CHANGED);
        }
        let base = self.api.base();
        let (url, body) = match self.api {
            Api::DeepSeek => (
                format!("{base}/chat/completions"),
                deepseek::body(model, text),
            ),
            Api::Claude => (
                format!("{base}/messages"),
                json!({"model":model,"max_tokens":1024,"messages":[{"role":"user","content":text}]}),
            ),
            Api::Gemini => (
                format!("{base}/models/{model}:generateContent"),
                json!({"contents":[{"role":"user","parts":[{"text":text}]}],"generationConfig":{"maxOutputTokens":2048}}),
            ),
        };
        let data = response(self.api.client(&self.key)?.post(url).json(&body)).await?;
        *tokens = self.api.tokens(&data);
        self.api.answer(&data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_totals_include_cached_tokens_only_once() {
        assert_eq!(
            Api::DeepSeek
                .tokens(&json!({"usage":{"total_tokens":25,"prompt_cache_hit_tokens":10}})),
            Some(25)
        );
        assert_eq!(
            Api::Gemini
                .tokens(&json!({"usageMetadata":{"totalTokenCount":102,"thoughtsTokenCount":15}})),
            Some(102)
        );
        assert_eq!(Api::Claude.tokens(&json!({"usage":{"input_tokens":10,"output_tokens":5,"cache_creation_input_tokens":3,"cache_read_input_tokens":7}})),Some(25));
        assert_eq!(
            Api::Claude.tokens(&json!({"usage":{"input_tokens":0,"output_tokens":0}})),
            Some(0)
        );
        assert_eq!(
            Api::Claude.tokens(&json!({"usage":{"input_tokens":10}})),
            None
        );
        assert!(Api::DeepSeek
            .tokens(&json!({"usage":{"total_tokens":-1}}))
            .is_none());
    }
    #[test]
    fn filters_and_binds_provider_models() {
        let list=Api::Gemini.catalogue(&json!({"models":[{"name":"models/gemini-x","supportedGenerationMethods":["generateContent"]},{"name":"models/other"},{"name":"models/../../x","supportedGenerationMethods":["generateContent"]}]})).unwrap();
        assert_eq!(list, ["gemini-x"]);
        assert_eq!(
            Api::Claude
                .catalogue(&json!({"data":[{"id":"test"}]}))
                .unwrap(),
            ["test"]
        );
        assert_eq!(
            Api::Claude
                .answer(&json!({"stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}))
                .unwrap(),
            "ok"
        );
        assert_eq!(Api::Gemini.answer(&json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"private"},{"text":"ok"}]}}]})).unwrap(),"ok");
        let store = Accounts::default();
        store
            .attach(Ticket {
                api: Api::Gemini,
                info: Connection {
                    id: "test".into(),
                    models: list,
                },
                key: String::new(),
            })
            .unwrap();
        assert!(store.resolve(Api::Gemini, "test", "gemini-x").is_ok());
        assert!(store.resolve(Api::Claude, "test", "gemini-x").is_err());
        assert!(store.resolve(Api::Gemini, "other", "gemini-x").is_err());
        assert!(store.resolve(Api::Gemini, "test", "other").is_err());
        for code in [301, 401, 402, 403, 429, 500] {
            assert!(check(code).is_err());
        }
        assert!(Api::DeepSeek.client("invalid\nkey").is_err());
    }
}
