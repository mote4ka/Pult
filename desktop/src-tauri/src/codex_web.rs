//! Independent website sessions, isolated from local chat commands.
#[cfg(any(target_os = "macos", test))]
pub(crate) mod selection;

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
    Failure("Не удалось открыть веб-чат. Попробуйте открыть сайт в браузере.");
const BROWSER_FAILED: Failure = Failure("Не удалось запустить браузер.");

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    #[serde(skip_deserializing)]
    App,
    Browser,
    #[cfg(target_os = "macos")]
    Chrome,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    Codex,
    ChatGPT,
    Gemini,
    DeepSeek,
    Kimi,
}

impl Service {
    fn url(self) -> &'static str {
        match self {
            Self::Codex => CLOUD,
            Self::ChatGPT => "https://chatgpt.com/",
            Self::Gemini => "https://gemini.google.com/app",
            Self::DeepSeek => "https://chat.deepseek.com/",
            Self::Kimi => "https://www.kimi.com/",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::ChatGPT => "chatgpt",
            Self::Gemini => "gemini",
            Self::DeepSeek => "deepseek",
            Self::Kimi => "kimi",
        }
    }

    fn allows(self, url: &Url) -> bool {
        if matches!(self, Self::Codex | Self::ChatGPT) {
            return allowed(url);
        }
        if !secure(url) {
            return false;
        }
        match url.host_str() {
            Some("accounts.google.com" | "challenges.cloudflare.com") => true,
            Some("gemini.google.com" | "consent.google.com") => self == Self::Gemini,
            Some("chat.deepseek.com" | "platform.deepseek.com") => self == Self::DeepSeek,
            Some("www.kimi.com" | "kimi.com" | "auth.kimi.com") => self == Self::Kimi,
            _ => false,
        }
    }
}

// Apply this check to top-level redirects as well as links. Never forward a
// redirected URL (which may contain OAuth state) to the system browser.
fn secure(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
}

fn allowed(url: &Url) -> bool {
    secure(url)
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
        .title("Codex Web · chatgpt.com · Pult")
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
                let _ = window.set_title(&format!("Codex Web · {host} · Pult"));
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

async fn show_browser(service: Service) -> Result<()> {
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
        .arg(service.url())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    match tokio::time::timeout(std::time::Duration::from_secs(12), launch).await {
        Ok(Ok(exit)) if exit.success() => Ok(()),
        Ok(_) => Err(BROWSER_FAILED),
        Err(_) => Err(Failure("Браузер не подтвердил запуск. Проверьте его окно.")),
    }
}

#[tauri::command]
pub async fn open_codex_web(
    app: AppHandle,
    target: Target,
    service: Option<Service>,
) -> Result<()> {
    match target {
        Target::App => show_web(&app),
        Target::Browser => show_browser(service.unwrap_or(Service::Codex)).await,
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
// Coordinates are fractions of the content area, not CSS pixels. This keeps
// browser zoom and high-DPI screens independent of native logical units.
#[derive(Deserialize, Clone, Copy)]
pub struct Bounds {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Bounds {
    fn measure(self, width: f64, height: f64) -> Result<tauri::Rect> {
        if ![self.left, self.top, self.right, self.bottom]
            .iter()
            .all(|n| (0.0..=1.0).contains(n))
        {
            return Err(WINDOW_FAILED);
        }
        let x = (self.left * width).ceil();
        let y = (self.top * height).ceil();
        let w = (self.right * width).floor() - x;
        let h = (self.bottom * height).floor() - y;
        if y < 1.0 || w < 1.0 || h < 1.0 {
            return Err(WINDOW_FAILED);
        }
        Ok(tauri::Rect {
            position: tauri::LogicalPosition::new(x, y).into(),
            size: tauri::LogicalSize::new(w, h).into(),
        })
    }

    fn rect(self, window: &tauri::Window) -> Result<tauri::Rect> {
        let scale = window.scale_factor().map_err(|_| WINDOW_FAILED)?;
        let size = window
            .inner_size()
            .map_err(|_| WINDOW_FAILED)?
            .to_logical::<f64>(scale);
        self.measure(size.width, size.height)
    }
}

// Preserve all pre-existing Codex profiles, also used by ChatGPT. Give
// unrelated services separate cookie stores even for the same slot number.
fn service_store(service: Service, slot: u8) -> Result<[u8; 16]> {
    let mut bytes = store_id(slot)?;
    bytes[14] = match service {
        Service::Codex | Service::ChatGPT => b'0',
        Service::Gemini => b'g',
        Service::DeepSeek => b'd',
        Service::Kimi => b'k',
    };
    Ok(bytes)
}

fn panel_label(service: Service, slot: u8) -> String {
    format!("{PANEL}{}-{slot}", service.key())
}

static FOREGROUND: AtomicU8 = AtomicU8::new(0);
// A pause (dialog, chat, or tab switch) clears the title owner, but keeps
// the most recent Codex tab eligible for one quick return.
#[cfg(target_os = "macos")]
static LAST_CODEX: AtomicU8 = AtomicU8::new(0);

fn keep_previous(service: Service, label: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        let last = LAST_CODEX.load(Ordering::Acquire);
        service == Service::Codex && last != 0 && label == panel_label(service, last)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (service, label);
        false
    }
}

fn activate(service: Service, slot: u8) {
    #[cfg(target_os = "macos")]
    LAST_CODEX.store(
        if service == Service::Codex { slot } else { 0 },
        Ordering::Release,
    );
    #[cfg(not(target_os = "macos"))]
    let _ = service;
    FOREGROUND.store(slot, Ordering::Release);
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Home,
    Reload,
    Device,
}

// Never accept an arbitrary URL, code or login token from the renderer.
#[tauri::command]
pub async fn web_action(app: AppHandle, service: Service, slot: u8, action: Action) -> Result<()> {
    service_store(service, slot)?;
    let view = app
        .get_webview(&panel_label(service, slot))
        .ok_or(WINDOW_FAILED)?;
    let address = match action {
        Action::Home => service.url(),
        Action::Reload => return view.reload().map_err(|_| WINDOW_FAILED),
        Action::Device if service == Service::Codex => DEVICE,
        Action::Device => return Err(WINDOW_FAILED),
    };
    view.navigate(Url::parse(address).map_err(|_| WINDOW_FAILED)?)
        .map_err(|_| WINDOW_FAILED)
}

#[tauri::command]
pub async fn pause_web_chat(app: AppHandle) -> Result<()> {
    let window = app.get_window("main").ok_or(WINDOW_FAILED)?;
    for view in window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with(PANEL))
    {
        if view.hide().is_err() {
            view.close().map_err(|_| WINDOW_FAILED)?;
        }
    }
    FOREGROUND.store(0, Ordering::Release);
    let _ = window.set_title("Pult");
    Ok(())
}

#[tauri::command]
pub async fn resize_web_chat(app: AppHandle, bounds: Bounds) -> Result<()> {
    let window = app.get_window("main").ok_or(WINDOW_FAILED)?;
    let rect = bounds.rect(&window)?;
    for view in window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with(PANEL))
    {
        view.set_bounds(rect).map_err(|_| WINDOW_FAILED)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn web_chat(
    app: AppHandle,
    slot: u8,
    service: Service,
    bounds: Option<Bounds>,
) -> Result<()> {
    let window = app.get_window("main").ok_or(WINDOW_FAILED)?;
    let previous: Vec<_> = window
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with(PANEL))
        .collect();
    if slot == 0 {
        activate(service, 0);
        for view in previous {
            view.close().map_err(|_| WINDOW_FAILED)?;
        }
        let _ = window.set_title("Pult");
        return Ok(());
    }
    let id = service_store(service, slot)?;
    let rect = bounds.ok_or(WINDOW_FAILED)?.rect(&window)?;
    #[cfg(target_os = "macos")]
    if slot > 1 {
        static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let supported = *SUPPORTED.get_or_init(|| {
            std::process::Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .output()
                .ok()
                .and_then(|out| String::from_utf8(out.stdout).ok())
                .and_then(|s| s.trim().split('.').next()?.parse::<u32>().ok())
                .is_some_and(|major| major >= 14)
        });
        if !supported {
            return Err(Failure(
                "Для раздельных веб-аккаунтов нужна macOS 14 или новее. Доступен только Web 1.",
            ));
        }
    }
    let label = panel_label(service, slot);
    let existing = previous.iter().find(|v| v.label() == label);
    FOREGROUND.store(0, Ordering::Release);
    for other in previous.iter().filter(|v| v.label() != label) {
        // Never stack two visible pages. On macOS keep at most two
        // isolated Codex pages, evicting the older one on a third open.
        if (existing.is_some() || keep_previous(service, other.label())) && other.hide().is_ok() {
            continue;
        }
        other.close().map_err(|_| WINDOW_FAILED)?;
    }
    if let Some(view) = existing {
        view.set_bounds(rect).map_err(|_| WINDOW_FAILED)?;
        view.show().map_err(|_| WINDOW_FAILED)?;
        activate(service, slot);
        if let Ok(url) = view.url() {
            if let Some(host) = url.host_str().filter(|_| service.allows(&url)) {
                let _ = window.set_title(&format!("Web {slot} · {host} · Pult"));
            }
        }
        return Ok(());
    }
    let url = Url::parse(service.url()).map_err(|_| WINDOW_FAILED)?;
    let view = tauri::WebviewBuilder::new(label, WebviewUrl::External(url))
        .disable_drag_drop_handler()
        .devtools(false)
        .on_navigation(move |url| service.allows(url))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |view, page| {
            if FOREGROUND.load(Ordering::Acquire) != slot {
                return;
            }
            if let Some(host) = page.url().host_str().filter(|_| service.allows(page.url())) {
                let _ = view
                    .window()
                    .set_title(&format!("Web {slot} · {host} · Pult"));
            }
        });
    #[cfg(any(target_os = "macos", windows))]
    let view = view.profile_identifier(id);
    // Separate directories also isolate old WebView2 versions without profile support.
    #[cfg(any(target_os = "linux", windows))]
    let view = {
        let dir = app.path().app_local_data_dir().map_err(|_| WINDOW_FAILED)?;
        if id[14] != b'0' {
            view.data_directory(dir.join(format!("pult-{}-{slot}", service.key())))
        } else if slot > 1 {
            view.data_directory(dir.join(format!("codex-web-{slot}")))
        } else if cfg!(target_os = "linux") {
            view.data_directory(dir.join("codex-web"))
        } else {
            view
        }
    };
    let child = window
        .add_child(view, rect.position, rect.size)
        .map_err(|_| WINDOW_FAILED)?;
    // Apply the final content bounds once the child has a native parent.
    child.set_bounds(rect).map_err(|_| WINDOW_FAILED)?;
    activate(service, slot);
    let _ = window.set_title(&format!("Web {slot} · {} · Pult", service.key()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_panel_stays_inside_measured_chat() {
        let panel = Bounds {
            left: 0.215,
            top: 0.141,
            right: 1.0,
            bottom: 0.99,
        };
        let rect = panel.measure(1001.0, 803.0).unwrap();
        assert_eq!(
            rect.position,
            tauri::Position::Logical(tauri::LogicalPosition::new(216.0, 114.0))
        );
        assert_eq!(
            rect.size,
            tauri::Size::Logical(tauri::LogicalSize::new(785.0, 680.0))
        );
        for bad in [-1.0, 0.0, 0.1, 1.1, f64::NAN] {
            assert!(Bounds {
                right: bad,
                ..panel
            }
            .measure(1010.0, 800.0)
            .is_err());
        }
    }

    #[test]
    fn providers_accept_only_their_own_sites_and_have_distinct_stores() {
        let mut stores = std::collections::HashSet::new();
        for service in [
            Service::Codex,
            Service::Gemini,
            Service::DeepSeek,
            Service::Kimi,
        ] {
            assert!(service.allows(&Url::parse(service.url()).unwrap()));
            for bad in [
                "https://gemini.google.com.evil.test/",
                "file:///tmp/test",
                "http://chat.deepseek.com",
                "https://user@www.kimi.com",
                "https://www.kimi.com:8443",
            ] {
                assert!(!service.allows(&Url::parse(bad).unwrap()));
            }
            for slot in 1..=9 {
                assert!(stores.insert(service_store(service, slot).unwrap()));
            }
        }
        assert!(!Service::Gemini.allows(&Url::parse(Service::DeepSeek.url()).unwrap()));
        assert!(serde_json::from_str::<Service>("\"chatgpt\"").is_ok());
        assert_eq!(
            service_store(Service::ChatGPT, 2).unwrap(),
            store_id(2).unwrap()
        );
    }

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
        assert!(serde_json::from_str::<Target>(r#""browser""#).is_ok());
        assert!(serde_json::from_str::<Target>(r#""app""#).is_err());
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
