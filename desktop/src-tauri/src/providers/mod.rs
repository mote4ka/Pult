mod activity;
pub(crate) mod assistant_api;
pub(crate) mod checks;
mod subagents;
pub use activity::{Action, Step};
mod codex;
pub(crate) mod installer;
pub(crate) mod local;
pub(crate) mod skills;
pub(crate) mod timing;
use crate::files::FileArea;
pub use codex::sign_in;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Event {
    Stage(&'static str),
    ProxyPing(Option<u64>),
    Heartbeat(i64),
    CheckpointFailed(bool),
    Text(String),
    Action(Action),
    Preview(String),
    Commentary(String),
    Answer,
    Accepted,
    Permission(Option<crate::permissions::Prompt>),
    Tokens(i64),
    Quota { at: i64, windows: Vec<Window> },
}

#[derive(Default)]
pub struct Progress {
    pub(crate) orchestrator: Option<crate::chat::team::Link>,
    pub(crate) team_usage: Vec<crate::analytics::WorkerUsage>,
    pub(crate) breakdown: crate::analytics::Breakdown,
    pub(crate) skills: Vec<Value>,
    pub(crate) memory: Option<crate::memory::TurnMemory>,
    pub(crate) checks: Option<checks::Delegate>,
    pub(crate) watch_quota: bool,
    pub(crate) resume_head: Option<String>,
    pub(crate) exhausted: Option<(String, String, i64)>,
    pub(crate) checkpoint: Option<crate::chat::checkpoint::Checkpoint>,
    pub context_info: crate::context_log::Info,
    pub partial: String,
    pub steps: Vec<Step>,
    pub(crate) delivered_image: bool,
    pub step_offset: usize,
    pub attachments: Vec<crate::attachments::Attachment>,
    pub tokens: Option<i64>,
    pub files: Option<FileArea>,
    pub(crate) team: Option<crate::chat::team::Tools>,
    pub(crate) inbox: Option<tokio::sync::mpsc::Receiver<crate::chat::steer::FollowUp>>,
}

impl Progress {
    pub fn record(&mut self, event: &Event) {
        if let Some(log) = &mut self.checkpoint {
            log.changed(event);
        }
        match event {
            Event::CheckpointFailed(_)
            | Event::Stage(_)
            | Event::ProxyPing(_)
            | Event::Heartbeat(_)
            | Event::Quota { .. }
            | Event::Permission(_)
            | Event::Preview(_)
            | Event::Accepted => (),
            Event::Text(text) => self.partial.push_str(text),
            Event::Answer => self.partial.clear(),
            Event::Commentary(text) => self
                .steps
                .push(Step::Note(text.chars().take(4000).collect())),
            Event::Action(action) => {
                self.delivered_image |=
                    action.kind == "image" && action.status == "done" && action.image.is_some();
                if let Some(Step::Action(previous)) = self
                    .steps
                    .iter_mut()
                    .find(|step| matches!(step, Step::Action(a) if a.id==action.id))
                {
                    *previous = action.clone();
                } else {
                    self.steps.push(Step::Action(action.clone()));
                }
            }
            Event::Tokens(n) => self.tokens = Some(*n),
        }
        if self.steps.len() > 100 {
            self.steps.remove(0);
            self.step_offset += 1;
        }
    }
}
mod process;
mod proxy_bridge;
use crate::domain::{Failure, Result};
pub use process::Config;
use process::Pipe;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

const MISMATCH: Failure =
    Failure("Вход или пространство изменились. Проверьте получателя и обновите данные.");
const STALE: Failure =
    Failure("Не удалось продолжить сессию. Проверьте вход или начните новый диалог.");
const INCOMPLETE: Failure = Failure("Клиент не завершил ответ. Проверьте подключение и лимиты.");
pub(crate) const ACCOUNT_CHECK_FAILED: &str =
    "Codex could not check the account. Refresh and try again.";
const NO_USAGE: &str = "Не удалось подтвердить остаток подписки. Обновите данные.";
const LIMIT: &str = "Лимит подписки исчерпан или расход остановлен.";
const BILLING: &str = "Нужен вход через поддерживаемую подписку. API и сторонние шлюзы отключены.";

pub fn digest(text: &str) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(64);
    for b in Sha256::digest(text.as_bytes()) {
        write!(&mut result, "{b:02x}").expect("write to string");
    }
    result
}
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub(crate) label: String,
    pub(crate) left: f64,
    pub(crate) reset: Option<i64>,
    pub(crate) duration_mins: Option<i64>,
}
impl Window {
    fn new(
        label: String,
        used: &Value,
        reset: Option<i64>,
        duration_mins: Option<i64>,
    ) -> Option<Self> {
        let used = used.as_f64()?;
        if !(0.0..=100.0).contains(&used) {
            return None;
        }
        Some(Self {
            label,
            left: 100.0 - used,
            reset,
            duration_mins,
        })
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Model {
    pub id: String,
    pub label: String,
    pub default: bool,
    pub efforts: Vec<String>,
    pub preferred: Option<String>,
    pub images: bool,
    #[serde(rename = "fastTier")]
    pub fast_tier: Option<String>,
}

#[derive(Clone, Debug, serde::Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Generation {
    pub model: String,
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<String>,
}
impl Generation {
    pub fn check(&self, status: &Account) -> Result<()> {
        if status.models.iter().any(|m| {
            m.id == self.model
                && (self.service_tier.is_none() || self.service_tier == m.fast_tier)
                && match &self.effort {
                    Some(e) => m.efforts.contains(e),
                    None => m.efforts.is_empty(),
                }
        }) {
            Ok(())
        } else {
            Err(Failure("Модель или уровень рассуждения недоступны. Обновите список и выберите другой вариант."))
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub identity: String,
    pub user: String,
    pub version: String,
    pub space: String,
    pub plan: String,
    pub models: Vec<Model>,
    pub windows: Vec<Window>,
    pub ready: bool,
    pub reason: String,
    pub login: Option<String>,
    pub missing_cli: bool,
    pub checked_at: i64,
    #[serde(skip)]
    pub servers: Vec<String>,
}

impl Account {
    // Choosing a recipient sends nothing. A send still authenticates again on its own pipe.
    pub(crate) fn recent_for_switch(&self, identity: &str, version: &str, at: i64) -> bool {
        self.ready
            && !identity.is_empty()
            && self.identity == identity
            && self.version == version
            && (0..120).contains(&at.saturating_sub(self.checked_at))
            && !self
                .windows
                .iter()
                .any(|w| w.reset.is_some_and(|reset| reset <= at))
    }

    pub fn blocked(reason: &str) -> Self {
        Self {
            checked_at: now(),
            reason: reason.into(),
            ..Default::default()
        }
    }
    pub fn missing_cli() -> Self {
        let reason = "Pult не нашёл Codex CLI. Откройте «Аккаунты», чтобы установить его.";
        Self {
            missing_cli: true,
            ..Self::blocked(reason)
        }
    }

    pub fn requires_login(&self) -> bool {
        !self.ready && !self.missing_cli && self.identity.is_empty() && self.login.is_some()
    }

    fn login(config: &Config) -> Self {
        Self {
            login: Some(config.login()),
            ..Self::blocked("Требуется вход")
        }
    }
    fn quota(&mut self, allowed: Option<bool>) {
        if allowed == Some(false) || self.windows.iter().any(|w| w.left == 0.0) {
            self.reason = LIMIT.into();
        } else if allowed != Some(true)
            || self
                .windows
                .iter()
                .any(|w| w.reset.is_some_and(|t| t <= now()))
        {
            self.reason = NO_USAGE.into();
        } else {
            self.ready = true
        }
    }
    pub fn authorize(&self, expected: &str) -> Result<()> {
        if self.identity.is_empty() || self.identity != expected {
            return Err(MISMATCH);
        }
        if !self.ready {
            return Err(if self.reason == LIMIT {
                Failure(LIMIT)
            } else {
                Failure(NO_USAGE)
            });
        }
        Ok(())
    }
}

pub struct Client {
    pub status: Account,
    pipe: Option<Pipe>,
    interrupt: Option<Value>,
}

impl Client {
    pub async fn connect(
        config: &Config,
        servers: &[String],
        sending: bool,
        session: Option<&str>,
    ) -> Result<Self> {
        if session.is_some_and(|id| !valid_id(id)) {
            return Err(STALE);
        }
        let (pipe, status) = codex::connect(config, servers, sending).await?;
        Ok(Self {
            status,
            pipe,
            interrupt: None,
        })
    }
    pub async fn chat(
        &mut self,
        config: &Config,
        session: Option<&str>,
        prompt: &str,
        generation: &Generation,
        progress: &mut Progress,
        stream: &tauri::ipc::Channel<Event>,
    ) -> Result<(String, String)> {
        let pipe = self.pipe.as_mut().ok_or(MISMATCH)?;
        codex::chat(
            pipe,
            config,
            session,
            prompt,
            generation,
            &mut self.interrupt,
            progress,
            stream,
        )
        .await
    }
    pub async fn close(&mut self, stop: bool) {
        if let Some(mut pipe) = self.pipe.take() {
            if stop {
                if let Some(message) = self.interrupt.take() {
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_secs(2),
                        pipe.write(message),
                    )
                    .await;
                }
            }
            pipe.finish().await;
        }
    }
}

#[cfg(test)]
mod tests;
