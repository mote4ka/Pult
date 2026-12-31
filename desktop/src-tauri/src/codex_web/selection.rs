//! Only the local workspace can request a selection from the visible Codex panel.
//! Never accept a URL, a script or a child label from the renderer.
use super::{secure, Url};
use serde::Deserialize;

fn conversation(url: &Url) -> bool {
    if !secure(url) || url.host_str() != Some("chatgpt.com") {
        return false;
    }
    let path = url.path();
    if path.contains('%')
        || path.split('/').any(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "auth" | "login" | "signup" | "oauth" | "device" | "callback" | "settings"
            )
        })
    {
        return false;
    }
    path == "/"
        || path == "/codex"
        || path.starts_with("/codex/")
        || path.starts_with("/c/")
        || path.strip_prefix("/g/").is_some_and(|s| {
            s.split_once('/')
                .is_some_and(|(id, rest)| !id.is_empty() && rest.starts_with("c/"))
        })
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    content = "text",
    rename_all = "lowercase",
    deny_unknown_fields
)]
enum Selection {
    Blocked,
    Empty,
    Long,
    Text(String),
}

fn decode(raw: &str) -> Result<String, &'static str> {
    if raw.len() > 200_000 {
        return Err("long");
    }
    match serde_json::from_str(raw) {
        Ok(Selection::Text(value)) if value.encode_utf16().count() > 32_000 => Err("long"),
        Ok(Selection::Text(value)) if !value.trim().is_empty() && !value.contains('\0') => {
            Ok(value)
        }
        Ok(Selection::Empty) => Err("empty"),
        Ok(Selection::Long) => Err("long"),
        _ => Err("blocked"),
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn web_selection(app: tauri::AppHandle, slot: u8) -> Result<String, &'static str> {
    use super::{panel_label, Ordering, Service, FOREGROUND, LAST_CODEX};
    use tauri::Manager;
    let current = || {
        (1..=9).contains(&slot)
            && FOREGROUND.load(Ordering::Acquire) == slot
            && LAST_CODEX.load(Ordering::Acquire) == slot
    };
    if !current() {
        return Err("blocked");
    }
    let view = app
        .get_webview(&panel_label(Service::Codex, slot))
        .ok_or("blocked")?;
    let url = view.url().map_err(|_| "blocked")?;
    if !conversation(&url) {
        return Err("blocked");
    }
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    view.eval_with_callback(include_str!("selection.js"), move |raw| {
        let _ = send.try_send(raw);
    })
    .map_err(|_| "blocked")?;
    let raw = tokio::time::timeout(std::time::Duration::from_secs(3), receive.recv())
        .await
        .map_err(|_| "blocked")?
        .ok_or("blocked")?;
    if !current() || view.url().ok().as_ref() != Some(&url) {
        return Err("blocked");
    }
    decode(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_conversation_routes_are_eligible() {
        for path in [
            "/",
            "/codex/cloud",
            "/codex/tasks/example",
            "/c/chat",
            "/g/team/c/chat",
        ] {
            assert!(conversation(
                &Url::parse(&format!("https://chatgpt.com{path}")).unwrap()
            ));
        }
        for url in [
            "https://auth.openai.com/codex/device",
            "https://chatgpt.com/auth/callback?code=example",
            "https://chatgpt.com/codex/login",
            "https://chatgpt.com/codex/%61uth",
            "https://chatgpt.com/settings",
            "https://chatgpt.com.evil.test/c/",
            "https://user@chatgpt.com/c/",
            "http://chatgpt.com/c/",
            "https://chatgpt.com:444/c/",
        ] {
            assert!(!conversation(&Url::parse(url).unwrap()));
        }
    }

    #[test]
    fn page_reply_is_bounded_and_never_returned_on_error() {
        assert_eq!(
            decode(r#"{"kind":"text","text":"ok\n☃"}"#).unwrap(),
            "ok\n☃"
        );
        assert_eq!(decode(r#"{"kind":"empty"}"#), Err("empty"));
        assert_eq!(decode(r#"{"kind":"long"}"#), Err("long"));
        for raw in [
            "",
            "null",
            r#"{"kind":"text","text":"\u0000"}"#,
            r#"{"kind":"text","text":"private","url":"other"}"#,
        ] {
            assert_eq!(decode(raw), Err("blocked"));
        }
        let long = serde_json::json!({"kind":"text","text":"🔥".repeat(16_001)});
        assert_eq!(decode(&long.to_string()), Err("long"));
    }
}
