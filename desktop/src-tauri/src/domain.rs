use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

pub type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug, Serialize)]
pub struct Failure(pub &'static str);

impl From<rusqlite::Error> for Failure {
    fn from(_: rusqlite::Error) -> Self {
        Self("Ошибка SQLite. Проверьте доступ к локальной базе и её формат.")
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub enabled: bool,
    pub event_kind: Option<String>,
    pub event_date: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderLink {
    pub path: String,
    pub fingerprint: String,
}

#[derive(Serialize, Debug)]
pub struct Project {
    #[serde(rename = "webSlot")]
    pub web_slot: Option<u8>,
    pub id: String,
    pub name: String,
    pub note: String,
    pub folder: Option<String>,
    pub files: Option<String>,
    pub roots: Vec<String>,
    pub groups: Vec<ChatFolder>,
    pub blocked: Vec<String>,
    pub policy: i64,
    pub restricted: bool,
    pub pinned: Option<String>,
    pub allowed: Vec<String>,
    pub turns: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub pending_memories: usize,
    pub permissions: crate::permissions::Settings,
    pub proxies: std::collections::BTreeMap<String, crate::proxy::Info>,
    pub draft_scope: String,
    pub revision: i64,
    pub imported: bool,
    pub source_available: bool,
    pub projects: Vec<Project>,
    pub chats: Vec<Conversation>,
    pub profiles: Vec<Profile>,
}

#[derive(Serialize, Debug)]
pub struct ChatFolder {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Debug)]
pub struct Recipient {
    pub id: String,
    pub identity: String,
}

#[derive(Serialize, Debug)]
pub struct Conversation {
    pub recipient: Option<Recipient>,
    pub interrupted: bool,
    pub group: Option<String>,
    pub task: Task,
    pub id: String,
    pub project: String,
    pub title: String,
    pub turns: i64,
    pub pinned: bool,
    pub archived: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub goal: String,
    pub decisions: String,
    pub next: String,
}

#[derive(Serialize)]
pub struct Turn {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeline: Option<crate::context_log::Timeline>,
    pub elapsed: Option<i64>,
    pub tokens: Option<i64>,
    pub steps: Vec<crate::providers::Step>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub deliveries: Vec<(String, String)>,
    pub attachments: Vec<crate::attachments::Preview>,
    pub cursor: Option<String>,
    // A confirmed delivery survives a reset but cannot resume a thread.
    #[serde(rename = "deliveredTo", skip_serializing_if = "Option::is_none")]
    pub delivered_to: Option<String>,
    #[serde(
        rename = "contextInfo",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub context_info: Option<crate::context_log::SessionInfo>,
    pub id: i64,
    pub profile: String,
    pub text: String,
    pub context: String,
    pub answer: String,
    pub state: String,
    pub error: String,
    pub created: i64,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    NewGroup {
        chat: Option<String>,
        project: String,
        name: String,
    },
    RenameGroup {
        id: String,
        name: String,
    },
    RemoveGroup {
        id: String,
    },
    MoveChat {
        id: String,
        group: Option<String>,
    },
    #[serde(skip)]
    LinkFiles {
        project: String,
        roots: Vec<FolderLink>,
        keep_rules: bool,
    },
    UnlinkFiles {
        project: String,
    },
    CreateChat {
        group: Option<String>,
        project: String,
    },
    ReuseChat {
        group: Option<String>,
        id: String,
        project: String,
    },
    DeleteChat {
        id: String,
    },
    DeleteProject {
        id: String,
    },
    #[serde(skip)]
    CreateLinkedProject {
        name: String,
        roots: Vec<FolderLink>,
    },
    RenameChat {
        id: String,
        name: String,
    },
    PinChat {
        id: String,
        pinned: bool,
    },
    ArchiveChat {
        id: String,
        archived: bool,
    },
    SetModel {
        id: String,
        model: String,
        effort: Option<String>,
    },
    CreateProject {
        name: String,
    },
    RenameProject {
        id: String,
        name: String,
    },
    TaskCard {
        id: String,
        task: Task,
    },
    #[serde(skip)]
    LinkRepository {
        project: String,
        folder: String,
        folder_id: String,
    },
    UnlinkRepository {
        project: String,
    },
    Note {
        project: String,
        text: String,
    },
    SetProxy {
        profile: String,
        proxy: Option<crate::proxy::Settings>,
    },
    CreateProfile {
        proxy: Option<crate::proxy::Settings>,
        provider: String,
        name: String,
    },
    RenameProfile {
        id: String,
        name: String,
    },
    Pool {
        profile: String,
        enabled: bool,
    },
    Access {
        project: String,
        restricted: bool,
        allowed: Vec<String>,
        blocked: Vec<String>,
    },
    Pin {
        project: String,
        profile: Option<String>,
    },
    Subscription {
        profile: String,
        event: Option<Subscription>,
    },
    Import,
}

#[derive(Deserialize)]
pub struct Subscription {
    pub kind: String,
    pub date: String,
}

impl Subscription {
    pub fn validate(&self) -> Result<()> {
        if !matches!(self.kind.as_str(), "end" | "renewal")
            || self.date.len() != 10
            || self.date.starts_with("0000")
            || !self.date.bytes().all(|b| b.is_ascii_digit() || b == b'-')
            || NaiveDate::parse_from_str(&self.date, "%Y-%m-%d")
                .map(|date| date.to_string() != self.date)
                .unwrap_or(true)
        {
            return Err(Failure(
                "Укажите вид события и существующую календарную дату.",
            ));
        }
        Ok(())
    }
}

pub fn label(value: &str) -> Result<&str> {
    let v = value.trim();
    if v.is_empty() || v.encode_utf16().count() > 60 || v.chars().any(char::is_control) {
        return Err(Failure("Введите название длиной от 1 до 60 символов."));
    }
    Ok(v)
}
