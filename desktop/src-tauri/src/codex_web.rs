//! Independent Codex website sessions, isolated from local chat commands.
use crate::domain::{Failure, Result};
use serde::Deserialize;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{
    webview::{NewWindowResponse, PermissionResponse},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

pub const DEVICE: &str = "https://auth.openai.com/codex/device";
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
    #[cfg(target_os = "macos")]
    Chrome,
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
                    // WKWebView also applies this policy to sign-in subframes.
                    | "setup.auth.openai.com"
                    | "sentinel.openai.com"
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

    // The original detached window always uses slot 1.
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

#[cfg(target_os = "macos")]
const CHROME: &str = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

#[cfg(target_os = "macos")]
fn chrome_command() -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(CHROME);
    cmd.arg(format!("--app={CLOUD}"));
    cmd
}

// Chrome itself is long-lived. A running browser must never keep the launch
// controls disabled. A second process can also hand off to an existing one.
#[cfg(any(target_os = "macos", all(test, unix)))]
async fn start_browser_process(
    mut command: tokio::process::Command,
    grace: std::time::Duration,
) -> Result<()> {
    use std::process::Stdio;
    const FAILED: Failure = Failure("Не удалось открыть Google Chrome. Нажмите «Открыть в браузере» или проверьте установку Chrome в «Программах».");
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    match tokio::time::timeout(grace, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(_) => Err(FAILED),
        Err(_) => {
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(())
        }
    }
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

    let launch = command
        .arg(CLOUD)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    match tokio::time::timeout(std::time::Duration::from_secs(12), launch).await {
        Ok(Ok(exit)) if exit.success() => Ok(()),
        Ok(_) => Err(BROWSER_FAILED),
        Err(_) => Err(Failure("Браузер не подтвердил запуск. Проверьте его окно или откройте chatgpt.com/codex/cloud вручную.")),
    }
}

#[tauri::command]
pub async fn open_codex_web(app: AppHandle, target: Target) -> Result<()> {
    match target {
        Target::App => show_web(&app),
        Target::Browser => show_browser().await,
        #[cfg(target_os = "macos")]
        Target::Chrome => {
            start_browser_process(chrome_command(), std::time::Duration::from_secs(2)).await
        }
    }
}

// Slot 1 keeps the original store. Only a small integer crosses IPC, never
// a path, site URL, account credential, CLI identity or conversation.
fn store_id(slot: u8) -> Result<[u8; 16]> {
    if !(1..=9).contains(&slot) {
        return Err(Failure("Неизвестный веб-профиль."));
    }
    let mut bytes = *b"pult-codex-web01";
    bytes[15] = b'0' + slot;
    Ok(bytes)
}

const PANEL: &str = "codex-panel-";
const BAR: f64 = 64.0;
// Only the foreground site may set the title. A retained panel can navigate
// while the user is working in the local chat.
static FOREGROUND: AtomicU8 = AtomicU8::new(0);

#[tauri::command]
pub async fn pause_web_chat(app: AppHandle, slot: u8) -> Result<()> {
    store_id(slot)?;
    let view = app
        .get_webview(&format!("{PANEL}{slot}"))
        .ok_or(WINDOW_FAILED)?;
    view.hide().map_err(|_| WINDOW_FAILED)?;
    FOREGROUND.store(0, Ordering::Release);
    let _ = view.window().set_title("Пульт");
    if let Some(main) = app.get_webview("main") {
        let _ = main.set_focus();
    }
    Ok(())
}

fn panel_size(window: &tauri::Window) -> Result<tauri::LogicalSize<f64>> {
    let scale = window.scale_factor().map_err(|_| WINDOW_FAILED)?;
    let mut size = window
        .inner_size()
        .map_err(|_| WINDOW_FAILED)?
        .to_logical::<f64>(scale);
    size.height = (size.height - BAR).max(1.0);
    Ok(size)
}

#[tauri::command]
pub async fn resize_web_chat(app: AppHandle) -> Result<()> {
    let window = app.get_window("main").ok_or(WINDOW_FAILED)?;
    let size = panel_size(&window)?;
    for view in window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with(PANEL))
    {
        view.set_bounds(tauri::Rect {
            position: tauri::LogicalPosition::new(0.0, BAR).into(),
            size: size.into(),
        })
        .map_err(|_| WINDOW_FAILED)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn web_chat(app: AppHandle, slot: u8, device: Option<bool>) -> Result<()> {
    let window = app.get_window("main").ok_or(WINDOW_FAILED)?;
    let previous: Vec<_> = window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with(PANEL))
        .collect();
    if slot == 0 {
        for view in previous {
            view.close().map_err(|_| WINDOW_FAILED)?;
        }
        FOREGROUND.store(0, Ordering::Release);
        let _ = window.set_title("Пульт");
        return Ok(());
    }
    let id = store_id(slot)?;
    #[cfg(target_os = "macos")]
    if slot > 1 {
        let supported = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .and_then(|s| s.trim().split('.').next()?.parse::<u32>().ok())
            .is_some_and(|major| major >= 14);
        if !supported {
            return Err(Failure(
                "Для раздельных веб-аккаунтов нужна macOS 14 или новее. Доступен только Web 1.",
            ));
        }
    }
    // A CLI device challenge never reuses the retained conversation.
    let label = if device == Some(true) {
        format!("{PANEL}device-{slot}")
    } else {
        format!("{PANEL}{slot}")
    };
    if let Some(view) = previous.iter().find(|v| v.label() == label) {
        resize_web_chat(app.clone()).await?;
        view.show().map_err(|_| WINDOW_FAILED)?;
        FOREGROUND.store(slot, Ordering::Release);
        let _ = view.set_focus();
        if let Ok(url) = view.url() {
            if let Some(host) = url.host_str().filter(|_| allowed(&url)) {
                let _ = window.set_title(&format!("Web {slot} · {host} · Пульт"));
            }
        }
        return Ok(());
    }
    let url =
        Url::parse(if device == Some(true) { DEVICE } else { CLOUD }).map_err(|_| WINDOW_FAILED)?;
    let view = tauri::WebviewBuilder::new(label, WebviewUrl::External(url))
        .devtools(false)
        .on_navigation(allowed)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |view, page| {
            if FOREGROUND.load(Ordering::Acquire) != slot {
                return;
            }
            if let Some(host) = page.url().host_str().filter(|_| allowed(page.url())) {
                let _ = view
                    .window()
                    .set_title(&format!("Web {slot} · {host} · Пульт"));
            }
        });
    #[cfg(any(target_os = "macos", windows))]
    let view = view.profile_identifier(id);
    // Separate directories also isolate old WebView2 versions without profile support.
    #[cfg(any(target_os = "linux", windows))]
    let view = {
        let dir = app.path().app_local_data_dir().map_err(|_| WINDOW_FAILED)?;
        if slot > 1 {
            view.data_directory(dir.join(format!("codex-web-{}", id[15] as char)))
        } else if cfg!(target_os = "linux") {
            view.data_directory(dir.join("codex-web"))
        } else {
            view
        }
    };
    let next = window
        .add_child(
            view,
            tauri::LogicalPosition::new(0.0, BAR),
            panel_size(&window)?,
        )
        .map_err(|_| WINDOW_FAILED)?;
    for view in previous {
        if view.close().is_err() {
            let _ = next.close();
            return Err(WINDOW_FAILED);
        }
    }
    FOREGROUND.store(slot, Ordering::Release);
    let _ = window.set_title(&format!("Web {slot} · Пульт"));
    let _ = next.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinct_web_stores_keep_the_original_session() {
        assert_eq!(store_id(1).unwrap(), *b"pult-codex-web01");
        let ids: std::collections::HashSet<_> = (1..=9).map(|s| store_id(s).unwrap()).collect();
        assert_eq!(ids.len(), 9);
        assert!(store_id(0).is_err() && store_id(10).is_err());
    }

    #[test]
    fn cloud_and_sign_in_are_https_only() {
        assert_eq!(CLOUD, "https://chatgpt.com/codex/cloud");
        for url in [
            CLOUD,
            "https://auth.openai.com/log-in",
            "https://setup.auth.openai.com/",
            "https://sentinel.openai.com/",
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
            "https://setup.auth.openai.com.example.org/",
            "https://other.openai.com/",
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

    #[cfg(target_os = "macos")]
    #[test]
    fn chrome_only_receives_the_fixed_cloud_address() {
        let cmd = chrome_command();
        assert_eq!(cmd.as_std().get_program(), std::ffi::OsStr::new(CHROME));
        assert_eq!(
            cmd.as_std().get_args().collect::<Vec<_>>(),
            [std::ffi::OsStr::new(
                "--app=https://chatgpt.com/codex/cloud"
            )]
        );
        assert!(matches!(
            serde_json::from_str::<Target>(r#""chrome""#),
            Ok(Target::Chrome)
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn launcher_does_not_wait_for_browser_exit_and_reports_launch_failures() {
        use std::time::Duration;
        use tokio::process::Command;
        let mut running = Command::new("/bin/sleep");
        running.arg("3");
        tokio::time::timeout(
            Duration::from_secs(1),
            start_browser_process(running, Duration::from_millis(30)),
        )
        .await
        .unwrap()
        .unwrap();
        for binary in ["/usr/bin/false", "/nonexistent/browser"] {
            assert!(
                start_browser_process(Command::new(binary), Duration::from_secs(2))
                    .await
                    .is_err()
            );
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
        assert_eq!(main["webviews"], serde_json::json!(["main"]));
        assert!(main.get("remote").is_none());
        assert_ne!(LABEL, "main");
    }
}
