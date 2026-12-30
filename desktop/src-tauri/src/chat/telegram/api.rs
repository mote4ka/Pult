use super::*;
use serde_json::{json, Value};

pub(super) struct Api {
    client: reqwest::Client,
    token: String,
    #[cfg(test)]
    pub(super) mock: Option<tokio::sync::mpsc::UnboundedSender<TestCall>>,
}
#[cfg(test)]
pub(super) type TestCall = (&'static str, Value, tokio::sync::oneshot::Sender<Value>);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Problem {
    Network,
    InvalidEntities,
    InvalidToken,
    Conflict,
    Slow(u64),
    Blocked,
}
impl Problem {
    pub fn label(self) -> &'static str {
        match self {
            Self::Network | Self::InvalidEntities => "network",
            Self::InvalidToken => "token",
            Self::Conflict => "conflict",
            Self::Slow(_) => "slow",
            Self::Blocked => "blocked",
        }
    }
}
fn valid(token: &str) -> bool {
    token.split_once(':').is_some_and(|(a, b)| {
        (4..=20).contains(&a.len())
            && a.bytes().all(|c| c.is_ascii_digit())
            && (20..=128).contains(&b.len())
            && b.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    })
}
impl Api {
    pub fn new(token: String) -> Result<Self> {
        if !valid(&token) {
            return Err(Failure("Telegram token format"));
        }
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| INVALID)?;
        Ok(Self {
            client,
            token,
            #[cfg(test)]
            mock: None,
        })
    }
    // Never log HTTP errors, URLs or response bodies. The URL itself contains the token.
    async fn call(
        &self,
        method: &'static str,
        params: Value,
    ) -> std::result::Result<Value, Problem> {
        #[cfg(test)]
        if let Some(tx) = &self.mock {
            let (send, recv) = tokio::sync::oneshot::channel();
            tx.send((method, params, send))
                .map_err(|_| Problem::Network)?;
            return recv.await.map_err(|_| Problem::Network);
        }
        let mut res = self
            .client
            .post(format!(
                "https://api.telegram.org/bot{}/{method}",
                self.token
            ))
            .header("Content-Type", "application/json")
            .body(params.to_string())
            .send()
            .await
            .map_err(|_| Problem::Network)?;
        let status = res.status().as_u16();
        let mut body = Vec::new();
        while let Some(bytes) = res.chunk().await.map_err(|_| Problem::Network)? {
            if body.len() + bytes.len() > 2 * 1024 * 1024 {
                return Err(Problem::Network);
            }
            body.extend_from_slice(&bytes);
        }
        let mut obj: Value = serde_json::from_slice(&body).map_err(|_| Problem::Network)?;
        match status {
            200 if obj["ok"] == true => Ok(obj["result"].take()),
            400 if method.starts_with("editMessage")
                && obj["description"]
                    .as_str()
                    .is_some_and(|s| s.contains("message is not modified")) =>
            {
                Ok(Value::Null)
            }
            400 if obj["description"].as_str().is_some_and(|s| {
                s.contains("entities") || s.contains("entity") || s.contains("URL")
            }) =>
            {
                Err(Problem::InvalidEntities)
            }
            401 | 404 => Err(Problem::InvalidToken),
            409 => Err(Problem::Conflict),
            403 => Err(Problem::Blocked),
            429 => Err(Problem::Slow(
                obj["parameters"]["retry_after"]
                    .as_u64()
                    .unwrap_or(10)
                    .clamp(1, 3600),
            )),
            _ => Err(Problem::Network),
        }
    }
    pub async fn verify(&self) -> Result<String> {
        let info = self.call("getMe", json!({})).await.map_err(|p| match p {
            Problem::InvalidToken => Failure("Telegram token rejected"),
            _ => Failure("Telegram unavailable"),
        })?;
        info["username"]
            .as_str()
            .filter(|s| {
                info["is_bot"] == true
                    && !s.is_empty()
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            })
            .map(String::from)
            .ok_or(INVALID)
    }
    pub async fn poll(&self, offset: i64) -> std::result::Result<Vec<Value>, Problem> {
        let value = self
            .call(
                "getUpdates",
                json!({"offset":offset,"limit":20,"timeout":8,"allowed_updates":["message","callback_query"]}),
            )
            .await?;
        serde_json::from_value(value).map_err(|_| Problem::Network)
    }
    pub async fn acknowledge(&self, id: &str, expired: Option<Language>) {
        let mut params = json!({"callback_query_id":id});
        if let Some(l) = expired {
            params["text"] = json!(l.t(
                "Меню устарело. Откройте его заново.",
                "Menu expired. Open it again.",
                "菜单已过期，请重新打开。"
            ));
        }
        let _ = self.call("answerCallbackQuery", params).await;
    }

    pub async fn update_menu(
        &self,
        owner: i64,
        c: &Config,
        message_id: i64,
        message: &Message,
    ) -> std::result::Result<(), Problem> {
        self.call(
            "editMessageReplyMarkup",
            json!({
                "chat_id":owner, "message_id":message_id, "reply_markup":inline_buttons(c,message)
            }),
        )
        .await?;
        Ok(())
    }

    pub async fn update_page(
        &self,
        owner: i64,
        c: &Config,
        message_id: i64,
        mut message: Message,
    ) -> std::result::Result<(), Problem> {
        message.truncate(4000);
        self.call(
            "editMessageText",
            json!({
                "chat_id":owner, "message_id":message_id, "text":message.text,
                "entities":message.entities, "reply_markup":inline_buttons(c,&message),
                "link_preview_options":{"is_disabled":true},
            }),
        )
        .await?;
        Ok(())
    }

    pub async fn send(
        &self,
        owner: i64,
        c: &Config,
        mut message: Message,
    ) -> std::result::Result<(), Problem> {
        message.truncate(4000);
        let mut params = json!({
            "chat_id":owner, "text":message.text, "entities":message.entities,
            "protect_content":c.protect, "link_preview_options":{"is_disabled":true},
        });
        if c.owner == Some(owner) {
            params["reply_markup"] = if message.rows.is_empty() {
                let rows = c.language.home();
                let count = if c.access.control {
                    rows.len()
                } else {
                    rows.len() - 1
                };
                json!({"keyboard": &rows[..count],"resize_keyboard":true})
            } else {
                inline_buttons(c, &message)
            };
        }
        // Retry only an explicit rejection, never an ambiguous network failure.
        match self.call("sendMessage", params.clone()).await {
            Err(Problem::InvalidEntities) if !message.entities.is_empty() => {
                params["entities"] = json!([]);
                self.call("sendMessage", params).await?;
            }
            result => {
                result?;
            }
        }
        Ok(())
    }
}

fn inline_buttons(c: &Config, message: &Message) -> Value {
    let rows = message
        .rows
        .iter()
        .map(|row| {
            row.iter()
                .map(|(label, cmd)| {
                    let data = format!("{}:{cmd}", scope_tag(c));
                    json!({"text":label, "callback_data":data})
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    json!({"inline_keyboard":rows})
}

fn scope_tag(c: &Config) -> &str {
    c.scope.get(..10).unwrap_or(&c.scope)
}

fn callback<'a>(c: &Config, query: &'a Value) -> Option<&'a str> {
    let owner = c.owner?;
    let message = &query["message"];
    if query["from"]["id"].as_i64()? != owner
        || query["from"]["is_bot"] != false
        || message["chat"]["type"] != "private"
        || message["chat"]["id"].as_i64()? != owner
        || message["from"]["is_bot"] != true
        || message["date"].as_i64()? < c.since
        || query["id"].as_str()?.is_empty()
    {
        return None;
    }
    let data = query["data"].as_str()?;
    let (tag, command) = data.split_once(':')?;
    if data.len() > 64
        || tag != scope_tag(c)
        || !command.starts_with('/')
        || !command[1..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    // A stop button is always bound to a specific operation.
    if let Some(key) = command.strip_prefix("/stop_") {
        return (key.len() == 12 && key.bytes().all(|b| b.is_ascii_hexdigit())).then_some(command);
    }
    // Never treat arbitrary callback data as a paid prompt.
    matches!(
        command.split('_').next()?,
        "/project"
            | "/projects"
            | "/chats"
            | "/chat"
            | "/read"
            | "/history"
            | "/account"
            | "/subagents"
            | "/model"
            | "/alert"
            | "/settings"
            | "/language"
            | "/status"
            | "/tasks"
            | "/limits"
            | "/help"
    )
    .then_some(command)
}

pub(super) fn clip(s: &str, limit: usize) -> String {
    let mut remaining = limit;
    for (i, c) in s.char_indices() {
        if remaining < c.len_utf16() {
            return format!("{}…", &s[..i]);
        }
        remaining -= c.len_utf16();
    }
    s.to_owned()
}
fn incoming(update: &Value, since: i64, at: i64) -> Option<(i64, &str)> {
    let m = &update["message"];
    let user = m["from"]["id"].as_i64()?;
    let time = m["date"].as_i64()?;
    if user <= 0
        || m["chat"]["id"].as_i64() != Some(user)
        || m["chat"]["type"] != "private"
        || m["from"]["is_bot"] != false
        || time < since
        || !(at - 120..=at + 15).contains(&time)
        || [
            "forward_origin",
            "forward_from",
            "forward_date",
            "via_bot",
            "sender_chat",
            "business_connection_id",
        ]
        .iter()
        .any(|k| m.get(*k).is_some())
    {
        return None;
    }
    let text = m["text"].as_str()?.trim();
    (!text.is_empty() && text.encode_utf16().count() <= 4096).then_some((user, text))
}

// Commit the offset before any side effect. A crash may lose an acknowledgement,
// but a repeated update must never submit a second paid request.
pub(super) fn claim(store: &Store, run: &str, msg: &Value) -> Result<Option<(Config, String)>> {
    let Some(seq) = msg["update_id"]
        .as_i64()
        .filter(|v| *v >= 0 && *v < i64::MAX)
    else {
        return Err(INVALID);
    };
    update(store, |c, _| {
        if !c.active || c.run != run || seq < c.offset {
            return Ok(None);
        }
        c.offset = seq + 1;
        if let Some(query) = msg.get("callback_query") {
            return Ok(callback(c, query).map(|cmd| (c.clone(), cmd.to_owned())));
        }
        let at = now();
        let Some((user, text)) = incoming(msg, c.since, at) else {
            return Ok(None);
        };
        if c.owner == Some(user) {
            return Ok(Some((c.clone(), text.to_owned())));
        }
        if c.owner.is_none()
            && c.candidate.is_none()
            && c.expires > at
            && !c.code.is_empty()
            && text.strip_prefix("/start ") == Some(c.code.as_str())
        {
            c.candidate = Some(user);
            c.code.clear();
        }
        Ok(None)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn token_cannot_change_host_or_path() {
        let t = "123456:example_only_aaaaaaaaaaaaaaa";
        assert!(valid(t));
        for suffix in ["/proxy", "?test", "@host", "%20", " #"] {
            assert!(!valid(&format!("{t}{suffix}")))
        }
        assert_eq!(clip("💡💡x", 3), "💡…");
    }
}
