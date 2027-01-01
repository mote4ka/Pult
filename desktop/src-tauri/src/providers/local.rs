//! Read the local Codex library. These calls never resume a thread or bind it to a Pult chat.
use super::Client;
use super::{
    codex::{initialize, rpc},
    Config, Failure, Pipe, Result,
};
use crate::storage::Store;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::State;
use uuid::Uuid;

const UNAVAILABLE: Failure = Failure("Не удалось прочитать локальную историю Codex.");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    data: Vec<T>,
    next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<Thread>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    id: String,
    title: String,
    folder: String,
    updated_at: i64,
    archived: bool,
    model: Option<String>,
    effort: Option<String>,
}

#[derive(Serialize)]
pub struct Message {
    user: bool,
    text: String,
    images: usize,
    truncated: bool,
}

fn thread(row: &Value) -> Option<Thread> {
    let id = row["id"].as_str()?;
    Uuid::parse_str(id).ok()?;
    let folder = row["cwd"]
        .as_str()
        .unwrap_or_default()
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or_default();
    if row["originator"] == "pult"
        || (row["originator"].is_null() && folder == "chat-workdir")
        || row["ephemeral"] == true
        || row["source"].is_object()
    {
        return None;
    }
    let title = [row["name"].as_str(), row["preview"].as_str()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .unwrap_or_default();
    Some(Thread {
        id: id.into(),
        title: title
            .chars()
            .take(180)
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" "),
        folder: folder.into(),
        archived: archived(row),
        updated_at: row["updatedAt"].as_i64().unwrap_or_default(),
        model: row["model"].as_str().map(String::from),
        effort: row["reasoningEffort"].as_str().map(String::from),
    })
}

fn archived(row: &Value) -> bool {
    row["path"]
        .as_str()
        .is_some_and(|path| path.split(['/', '\\']).any(|s| s == "archived_sessions"))
}

fn message(item: &Value) -> Option<Message> {
    let mut images = 0;
    let (user, mut text) = match item["type"].as_str()? {
        "userMessage" => {
            let mut parts = Vec::new();
            for input in item["content"].as_array()? {
                match input["type"].as_str() {
                    Some("text") => parts.push(input["text"].as_str().unwrap_or_default()),
                    Some("image" | "localImage") => images += 1,
                    _ => (),
                }
            }
            (true, parts.join("\n"))
        }
        "agentMessage" if item["phase"] != "commentary" => {
            (false, item["text"].as_str()?.to_owned())
        }
        _ => return None,
    };
    if text.trim().is_empty() && images == 0 {
        return None;
    }
    // A single loaded message must not be cut below the handoff limit.
    let cut = text.char_indices().nth(crate::context::MAX_SHARED_CHARS);
    if let Some((index, _)) = cut {
        text.truncate(index);
    }
    Some(Message {
        user,
        text,
        images,
        truncated: cut.is_some(),
    })
}

fn messages(page: &Value) -> Result<Vec<Message>> {
    // Codex pages run newest to oldest, while items within each turn are chronological.
    let mut data = Vec::new();
    for turn in page["data"].as_array().ok_or(UNAVAILABLE)?.iter().rev() {
        data.extend(
            turn["items"]
                .as_array()
                .ok_or(UNAVAILABLE)?
                .iter()
                .filter_map(message),
        );
    }
    Ok(data)
}

// A profile is a store ID, never a path. Missing or disabled profiles must not
// fall back to the machine's history, even on a subsequent page.
fn history_config(state: &Store, source: Option<&str>) -> Result<Config> {
    match source {
        Some(id) => state.config(id),
        None => Ok(
            Config::local_history(state.file.parent().ok_or(UNAVAILABLE)?)?
                .with_proxy(crate::proxy::route(&state.open()?, "codex")?),
        ),
    }
}

// CODEX_HOME may point at a managed profile. In that case use its own
// enablement, login lock and proxy, even if the native source was selected.
fn managed_source(state: &Store, dir: &std::path::Path) -> Result<Option<String>> {
    let root = state.file.parent().ok_or(UNAVAILABLE)?.join("profiles");
    let Ok(root) = root.canonicalize() else {
        return Ok(None);
    };
    let dir = dir.canonicalize().map_err(|_| UNAVAILABLE)?;
    if !dir.starts_with(&root) {
        return Ok(None);
    }
    let id = state
        .workspace()?
        .profiles
        .into_iter()
        .find(|p| {
            let key = if p.id.starts_with("legacy:") {
                super::digest(&p.id)
            } else if let Ok(uuid) = Uuid::parse_str(&p.id) {
                uuid.to_string()
            } else {
                return false;
            };
            root.join(key) == dir
        })
        .ok_or(UNAVAILABLE)?
        .id;
    Ok(Some(id))
}

async fn browse<T>(
    state: &Store,
    source: Option<String>,
    cursor: Option<String>,
    read: impl AsyncFnOnce(&mut Pipe, Option<String>) -> Result<T>,
) -> Result<T> {
    if cursor.as_ref().is_some_and(|s| s.len() > 4096) {
        return Err(UNAVAILABLE);
    }
    let _activity = state.activity(false)?;
    let source = if source.is_none() && Config::custom_history_dir().is_some() {
        let config = Config::local_history(state.file.parent().ok_or(UNAVAILABLE)?)?;
        managed_source(state, &config.dir)?
    } else {
        source
    };
    let _profile =
        crate::chat::queue::profile_guard(state, source.as_deref().unwrap_or("codex"), false)?;
    let config = history_config(state, source.as_deref())?;
    tokio::time::timeout(Duration::from_secs(25), async {
        let mut pipe = initialize(&config, &[]).await?;
        let result = read(&mut pipe, cursor).await;
        pipe.finish().await;
        result
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub async fn list_codex_threads(
    state: State<'_, Store>,
    source_profile: Option<String>,
    archived: bool,
    query: String,
    cursor: Option<String>,
) -> Result<Page<Thread>> {
    let query = query.trim();
    if query.chars().count() > 200 {
        return Err(UNAVAILABLE);
    }
    browse(&state, source_profile, cursor, async |pipe, mut cursor| {
        // A whole page can be Pult sessions. Skip those pages, but bound the scan.
        for id in 2..=9 {
            let page = rpc(
                pipe,
                id,
                "thread/list",
                json!({
                    "archived": archived, "cursor": cursor, "limit": 40,
                    "sortKey": "updated_at", "sortDirection": "desc", "modelProviders": [],
                    "useStateDbOnly": true, "searchTerm": (!query.is_empty()).then_some(query)
                }),
                UNAVAILABLE,
            )
            .await?;
            let data: Vec<_> = page["data"]
                .as_array()
                .ok_or(UNAVAILABLE)?
                .iter()
                .filter_map(thread)
                .collect();
            let next_cursor = page["nextCursor"].as_str().map(String::from);
            if !data.is_empty() || next_cursor.is_none() || id == 9 {
                return Ok(Page {
                    data,
                    next_cursor,
                    head: None,
                    metadata: None,
                });
            }
            cursor = next_cursor;
        }
        Err(UNAVAILABLE)
    })
    .await
}

#[tauri::command]
pub async fn read_codex_thread(
    state: State<'_, Store>,
    source_profile: Option<String>,
    thread_id: String,
    cursor: Option<String>,
) -> Result<Page<Message>> {
    Uuid::parse_str(&thread_id).map_err(|_| UNAVAILABLE)?;
    browse(&state, source_profile, cursor, async |pipe, cursor| {
        let meta = rpc(
            pipe,
            2,
            "thread/read",
            json!({"threadId":thread_id}),
            UNAVAILABLE,
        )
        .await?;
        let metadata = thread(&meta["thread"])
            .filter(|t| t.id == thread_id)
            .ok_or(UNAVAILABLE)?;
        let page = rpc(
            pipe,
            3,
            "thread/turns/list",
            json!({
                "threadId":thread_id, "cursor":cursor, "limit":10,
                "sortDirection":"desc", "itemsView":"summary"
            }),
            UNAVAILABLE,
        )
        .await?;
        Ok(Page {
            data: messages(&page)?,
            next_cursor: page["nextCursor"].as_str().map(String::from),
            head: latest(&page),
            metadata: Some(metadata),
        })
    })
    .await
}

// A stale page must not append a message after an unseen or unfinished turn.
fn latest(page: &Value) -> Option<String> {
    let turn = page["data"].as_array()?.first()?;
    match turn["status"].as_str()? {
        "completed" | "interrupted" | "failed" => Some(turn["id"].as_str()?.to_owned()),
        _ => None,
    }
}

pub(crate) async fn prepare_reply(
    client: &mut Client,
    id: &str,
    head: &str,
) -> Result<std::path::PathBuf> {
    let pipe = client.pipe.as_mut().ok_or(UNAVAILABLE)?;
    let meta = rpc(
        pipe,
        20,
        "thread/read",
        json!({"threadId": id}),
        UNAVAILABLE,
    )
    .await?;
    let row = &meta["thread"];
    if thread(row).is_none_or(|t| t.id != id) || row["status"]["type"] == "active" || archived(row)
    {
        return Err(UNAVAILABLE);
    }
    let cwd = std::path::PathBuf::from(row["cwd"].as_str().ok_or(UNAVAILABLE)?);
    if !cwd.is_absolute() {
        return Err(UNAVAILABLE);
    }
    let page = rpc(
        pipe,
        21,
        "thread/turns/list",
        json!({
            "threadId": id, "limit": 1, "sortDirection":"desc", "itemsView":"notLoaded"
        }),
        UNAVAILABLE,
    )
    .await?;
    if head.is_empty() || latest(&page).as_deref() != Some(head) {
        return Err(Failure(
            "Чат Codex изменился или занят. Обновите переписку.",
        ));
    }
    Ok(cwd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_sources_use_distinct_enabled_profiles_and_never_accept_paths() {
        use crate::domain::Change;
        let temp = tempfile::tempdir().unwrap();
        let db = Store {
            file: temp.path().join("desktop.sqlite"),
            source: temp.path().join("unused"),
        };
        let create = |rev, name: &str| {
            db.apply(
                rev,
                Change::CreateProfile {
                    provider: "codex".into(),
                    name: name.into(),
                    proxy: None,
                },
            )
            .unwrap()
            .profiles
            .last()
            .unwrap()
            .id
            .clone()
        };
        let a = create(0, "A");
        let b = create(1, "B");
        for id in [&a, &b] {
            let config = history_config(&db, Some(id)).unwrap();
            assert_eq!(config.dir, temp.path().join("profiles").join(id));
            assert_eq!(managed_source(&db, &config.dir).unwrap().as_ref(), Some(id));
        }
        assert_ne!(a, b);
        assert!(managed_source(&db, temp.path()).unwrap().is_none());
        assert!(managed_source(&db, &temp.path().join("profiles")).is_err());
        db.apply(
            2,
            Change::Pool {
                profile: a.clone(),
                enabled: false,
            },
        )
        .unwrap();
        for rejected in [
            a.as_str(),
            "",
            "unknown",
            "../profiles",
            &Uuid::new_v4().to_string(),
        ] {
            assert!(history_config(&db, Some(rejected)).is_err());
        }
        assert!(history_config(&db, Some(&b)).is_ok());
    }

    #[test]
    fn only_a_finished_latest_turn_can_be_continued() {
        assert!(latest(&json!({"data":[]})).is_none());
        assert!(latest(
            &json!({"data":[{"id":"a","status":"inProgress"},{"id":"b","status":"completed"}]})
        )
        .is_none());
        assert_eq!(
            latest(&json!({"data":[{"id":"a","status":"completed"}]})).as_deref(),
            Some("a")
        );
    }

    #[test]
    fn only_recent_matching_checks_can_be_reused() {
        let mut a = super::super::Account {
            ready: true,
            checked_at: 100,
            identity: "a".into(),
            version: "v1".into(),
            ..Default::default()
        };
        assert!(a.recent_for_switch("a", "v1", 219));
        assert!(!a.recent_for_switch("b", "v1", 100));
        assert!(!a.recent_for_switch("a", "v2", 100));
        assert!(!a.recent_for_switch("a", "v1", 99));
        assert!(!a.recent_for_switch("a", "v1", 220));
        a.ready = false;
        assert!(!a.recent_for_switch("a", "v1", 101));
    }

    #[test]
    fn filters_pult_and_handles_cross_platform_paths() {
        let mut row = json!({"id":Uuid::new_v4().to_string(), "name":"  ", "preview":" A\n B ",
            "cwd":r"C:\dev\sample\", "originator":"codex_cli_rs", "updatedAt":123});
        let t = thread(&row).unwrap();
        assert_eq!(
            (t.title.as_str(), t.folder.as_str(), t.updated_at),
            ("A B", "sample", 123)
        );
        assert!(!t.archived);
        row["path"] = json!(r"C:\test\archived_sessions\chat.jsonl");
        assert!(thread(&row).unwrap().archived);
        row["name"] = json!("Renamed");
        row["cwd"] = json!("/dev/work");
        assert_eq!(thread(&row).unwrap().title, "Renamed");
        row["originator"] = json!("pult");
        assert!(thread(&row).is_none());
        row["originator"] = Value::Null;
        row["cwd"] = json!("/tmp/test/chat-workdir");
        assert!(thread(&row).is_none());
        row["cwd"] = json!("/dev/work");
        row["source"] = json!({"subAgent": {}});
        assert!(thread(&row).is_none());
        row["source"] = json!("cli");
        row["id"] = json!("../bad");
        assert!(thread(&row).is_none());
    }

    #[test]
    fn long_local_messages_keep_their_text_up_to_the_handoff_limit() {
        let text = "a".repeat(150_000);
        let row = message(&json!({"type":"agentMessage","text":text})).unwrap();
        assert_eq!(row.text, text);
        assert!(!row.truncated);
        let long = "文".repeat(crate::context::MAX_SHARED_CHARS + 1);
        let row = message(&json!({"type":"agentMessage","text":long})).unwrap();
        assert_eq!(row.text.chars().count(), crate::context::MAX_SHARED_CHARS);
        assert!(row.truncated);
    }

    #[test]
    fn displays_only_conversation_text_in_order() {
        let page = json!({"data":[
            {"items":[{"type":"userMessage","content":[{"type":"image","url":"secret"}]}]},
            {"items":[
                {"type":"userMessage","content":[{"type":"text","text":"Hi"},{"type":"localImage","path":"secret"}]},
                {"type":"reasoning","text":"secret"},
                {"type":"commandExecution","text":"secret"},
                {"type":"agentMessage","phase":"commentary","text":"secret"},
                {"type":"agentMessage","phase":"final_answer","text":"Hello"}
            ]}
        ]});
        let rows = messages(&page).unwrap();
        assert_eq!(rows.len(), 3);
        assert!(rows[0].user && rows[0].text == "Hi" && rows[0].images == 1);
        assert!(!rows[1].user && rows[1].text == "Hello");
        assert!(rows[2].user && rows[2].text.is_empty() && rows[2].images == 1);
        assert!(!serde_json::to_string(&rows).unwrap().contains("secret"));
        assert!(messages(&json!({})).is_err());
    }
}
