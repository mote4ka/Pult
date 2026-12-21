//! The remote site lives in a child of the workspace, with no Pult commands.
use serde::Deserialize;
use tauri::{
    ipc::Channel,
    webview::{NewWindowResponse, PermissionResponse},
    LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewBuilder, WebviewUrl,
};

const LABEL: &str = "codex-web";
pub const DEVICE: &str = "https://auth.openai.com/codex/device";
const CLOUD: &str = "https://chatgpt.com/codex/cloud";

#[derive(Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Layout,
    Reload,
    Home,
    Device,
}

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
                    | "setup.auth.openai.com"
                    | "sentinel.openai.com"
                    | "challenges.cloudflare.com"
                    | "appleid.apple.com"
                    | "account.apple.com"
                    | "login.microsoftonline.com"
                    | "login.live.com"
                    | "github.com"
            )
        )
}

// Never pass authentication URLs, query parameters or page contents to React.
fn report(events: &Channel<String>, url: &Url) {
    if allowed(url) {
        let _ = events.send(url.host_str().unwrap_or_default().to_owned());
    }
}

fn place(
    main: &Webview,
    bounds: Option<Bounds>,
    action: Action,
    events: Channel<String>,
) -> tauri::Result<()> {
    let child = main.get_webview(LABEL);
    let Some(bounds) = bounds else {
        if let Some(view) = child {
            if view.hide().is_err() {
                view.close()?;
            }
        }
        return Ok(());
    };
    let position = LogicalPosition::new(bounds.x, bounds.y);
    let size = LogicalSize::new(bounds.width, bounds.height);
    let destination = Url::parse(if matches!(action, Action::Device) {
        DEVICE
    } else {
        CLOUD
    })
    .expect("fixed OpenAI URL");
    if let Some(view) = child {
        view.set_bounds(Rect {
            position: position.into(),
            size: size.into(),
        })?;
        view.show()?;
        match action {
            Action::Home | Action::Device => view.navigate(destination)?,
            Action::Reload => view.reload()?,
            Action::Layout => (),
        }
        return Ok(());
    }
    let blocked = events.clone();
    let popup = events.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(destination))
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            let permitted = allowed(url);
            if !permitted {
                let _ = blocked.send("blocked".into());
            }
            permitted
        })
        .on_new_window(move |_, _| {
            let _ = popup.send("popup".into());
            NewWindowResponse::Deny
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |_, page| report(&events, page.url()));
    #[cfg(any(target_os = "macos", windows))]
    let builder = builder.profile_identifier(*b"pult-codex-web01");
    #[cfg(target_os = "linux")]
    let builder = builder.data_directory(main.path().app_local_data_dir()?.join(LABEL));
    main.window().add_child(builder, position, size)?;
    Ok(())
}

// Creating a child synchronously from a WebView2 IPC handler can deadlock.
#[tauri::command]
pub async fn codex_web(
    webview: Webview,
    bounds: Option<Bounds>,
    action: Action,
    events: Channel<String>,
) -> Result<(), &'static str> {
    if webview.label() != "main"
        || bounds
            .as_ref()
            .is_some_and(|b| !(b.x >= 0.0 && b.y >= 0.0 && b.width >= 1.0 && b.height >= 1.0))
    {
        return Err("Invalid web panel");
    }
    tauri::async_runtime::spawn_blocking(move || place(&webview, bounds, action, events))
        .await
        .map_err(|_| "Web panel worker stopped")?
        .map_err(|_| "Cannot update web panel")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_navigation_to_trusted_https_hosts() {
        for url in [
            CLOUD,
            DEVICE,
            "https://auth.openai.com/log-in",
            "https://github.com/login",
        ] {
            assert!(allowed(&Url::parse(url).unwrap()));
        }
        for url in [
            "https://chatgpt.com.example.org",
            "https://example.org@chatgpt.com",
            "http://chatgpt.com",
            "https://auth.openai.com:444/",
            "tauri://localhost",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
    }
}
