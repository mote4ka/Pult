//! An independent web client. The only input from the local UI is where to open it.
use crate::domain::{Failure, Result};
use serde::Deserialize;
use tauri::{
    webview::{NewWindowResponse, PermissionResponse},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

const CLOUD: &str = "https://chatgpt.com/codex/cloud";
pub const LABEL: &str = "codex-web";
const WINDOW_FAILED: Failure =
    Failure("Не удалось открыть окно Codex Web. Попробуйте открыть сайт в браузере.");
const BROWSER_FAILED: Failure =
    Failure("Не удалось запустить браузер. Откройте chatgpt.com/codex/cloud вручную.");

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    App,
    Browser,
}

// Apply this check to top-level redirects as well as links. Never forward a
// redirected URL (which may contain OAuth state) to the system browser.
fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "chatgpt.com"
                    | "auth.chatgpt.com"
                    | "auth.openai.com"
                    | "auth0.openai.com"
                    | "accounts.google.com"
                    | "appleid.apple.com"
                    | "account.apple.com"
                    | "login.microsoftonline.com"
                    | "login.live.com"
                    | "challenges.cloudflare.com"
            )
        )
}

fn blocked(app: &AppHandle) {
    // No URL or OAuth parameters leave the webview.
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.set_title("Переход заблокирован · Откройте Codex Web в браузере");
    }
}

fn show_web(app: &AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return window
            .show()
            .and_then(|_| window.unminimize())
            .and_then(|_| window.set_focus())
            .map_err(|_| WINDOW_FAILED);
    }
    let url = Url::parse(CLOUD).map_err(|_| WINDOW_FAILED)?;
    let navigation = app.clone();
    let popup = app.clone();
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Codex Web · chatgpt.com · Пульт")
        .inner_size(1140.0, 780.0)
        .min_inner_size(640.0, 480.0)
        .resizable(true)
        .devtools(false)
        .on_navigation(move |url| {
            let permit = allowed(url);
            if !permit {
                blocked(&navigation);
            }
            permit
        })
        .on_new_window(move |_, _| {
            blocked(&popup);
            NewWindowResponse::Deny
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(|window, page| {
            if let Some(host) = page.url().host_str().filter(|_| allowed(page.url())) {
                let _ = window.set_title(&format!("Codex Web · {host} · Пульт"));
            }
        });

    // A single, stable website store, never a CODEX_HOME or a Pult profile ID.
    // On older macOS, WebKit falls back to this app's origin-partitioned store.
    #[cfg(any(target_os = "macos", windows))]
    let builder = builder.profile_identifier(*b"pult-codex-web01");
    #[cfg(target_os = "linux")]
    let builder = builder.data_directory(
        app.path()
            .app_local_data_dir()
            .map_err(|_| WINDOW_FAILED)?
            .join("codex-web"),
    );
    builder.build().map(|_| ()).map_err(|_| WINDOW_FAILED)
}

async fn show_browser() -> Result<()> {
    use std::process::Stdio;
    use tokio::process::Command;

    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut command = {
        let mut open = Command::new("rundll32.exe");
        open.creation_flags(0x08000000)
            .arg("url.dll,FileProtocolHandler");
        open
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut command = Command::new("xdg-open");

    let status = command
        .arg(CLOUD)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|_| BROWSER_FAILED)?;
    if status.success() {
        Ok(())
    } else {
        Err(BROWSER_FAILED)
    }
}

#[tauri::command]
pub async fn open_codex_web(app: AppHandle, target: Target) -> Result<()> {
    match target {
        Target::App => show_web(&app),
        Target::Browser => show_browser().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_and_sign_in_are_https_only() {
        assert_eq!(CLOUD, "https://chatgpt.com/codex/cloud");
        for url in [
            CLOUD,
            "https://auth.openai.com/log-in",
            "https://chatgpt.com/auth/callback?code=example",
        ] {
            assert!(allowed(&Url::parse(url).unwrap()));
        }
    }

    #[test]
    fn no_external_redirects_custom_schemes_local_ipc_or_lookalikes() {
        for url in [
            "http://chatgpt.com/codex/cloud",
            "https://chatgpt.com.example.org/",
            "https://auth.openai.com@other.example/",
            "https://user:pass@chatgpt.com/",
            "https://chatgpt.com:444/",
            "https://other.example/",
            "file:///tmp/test",
            "data:text/html,test",
            "tauri://localhost",
            "http://ipc.localhost/",
            "http://127.0.0.1:1420/",
            "javascript:void(0)",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()), "{url}");
        }
    }

    #[test]
    fn opening_web_cannot_take_a_url_or_profile() {
        for target in ["app", "browser"] {
            assert!(serde_json::from_value::<Target>(serde_json::json!(target)).is_ok());
        }
        for target in [
            serde_json::json!("https://example.org"),
            serde_json::json!({"profile":"codex"}),
        ] {
            assert!(serde_json::from_value::<Target>(target).is_err());
        }
    }

    #[test]
    fn web_window_has_no_local_or_remote_capability() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        assert_eq!(main["windows"], serde_json::json!(["main"]));
        assert!(main.get("remote").is_none());
        assert_ne!(LABEL, "main");
    }
}
