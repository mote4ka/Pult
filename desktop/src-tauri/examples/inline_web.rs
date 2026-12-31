//! Exercise the native child lifecycle on disposable runners, without a login or project database.
use pult_desktop::codex_web::{pause_web_chat, web_action, web_chat, Action, Bounds, Service};
use std::time::Duration;
use tauri::Manager;

// Tauri skips initial navigation for about:blank. Serve a real local document
// in this probe only, with no server, external resources or project access.
#[cfg(target_os = "macos")]
const FIXTURE: &str = "pultfixture://localhost/selection";

// Exercise the production expression and WKWebView result serialization locally.
#[cfg(target_os = "macos")]
async fn check_selection(app: &tauri::AppHandle) -> Result<(), &'static str> {
    let view = app.get_webview("main").ok_or("Missing test page")?;
    if view.url().map_err(|_| "Missing URL")?.as_str() != FIXTURE {
        return Err("Expected a disposable page");
    }
    let script = concat!(
        r#"(() => {
          const location = {origin:'https://chatgpt.com', pathname:'/codex/cloud'}
          const answer = document.getElementById('answer')
          const range = document.createRange()
          range.setStart(answer.firstChild, 7)
          range.setEnd(answer.firstChild, 13)
          const selection = window.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          return ("#,
        include_str!("../src/codex_web/selection.js"),
        ")})()"
    );
    let (tx, mut reply) = tokio::sync::mpsc::channel(1);
    view.eval_with_callback(script, move |value| {
        let _ = tx.try_send(value);
    })
    .map_err(|_| "Cannot check Web selection")?;
    let value = tokio::time::timeout(Duration::from_secs(5), reply.recv())
        .await
        .map_err(|_| "Web selection timed out")?
        .ok_or("Missing Web selection")?;
    let result: serde_json::Value =
        serde_json::from_str(&value).map_err(|_| "Invalid Web selection")?;
    if result != serde_json::json!({"kind":"text","text":"result"}) {
        return Err("Expected just the selected text");
    }
    println!("Verified selected text in a disposable WKWebView");
    Ok(())
}

async fn check(app: tauri::AppHandle) -> Result<(), &'static str> {
    let mut expected = 2;
    for (slot, width, action) in [
        (1, 0.8, None),
        (1, 0.8, Some(Action::Device)),
        (1, 0.0, None),
        (1, 0.6, None),
        (1, 0.6, Some(Action::Home)),
        // macOS 14+ supports switching persistent WKWebsiteDataStore profiles.
        #[cfg(target_os = "macos")]
        (2, 0.6, None),
        #[cfg(target_os = "macos")]
        (1, 0.6, None),
        #[cfg(target_os = "macos")]
        (3, 0.6, None),
        #[cfg(target_os = "macos")]
        (1, 0.6, None),
        (1, 0.0, None),
    ] {
        let top = if slot == 2 { 0.33 } else { 0.22 };
        if width > 0.0 {
            let bounds = Bounds {
                left: 0.16,
                top,
                right: 0.16 + width,
                bottom: 0.95,
            };
            web_chat(app.clone(), slot, Service::Codex, Some(bounds))
                .await
                .map_err(|_| "Cannot show panel")?;
            if let Some(action) = action {
                web_action(app.clone(), Service::Codex, slot, action)
                    .await
                    .map_err(|_| "Cannot navigate")?;
            }
        } else {
            pause_web_chat(app.clone())
                .await
                .map_err(|_| "Cannot pause panel")?;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
        let child = app
            .get_webview(&format!("codex-panel-codex-{slot}"))
            .ok_or("Missing site")?;
        #[cfg(target_os = "macos")]
        if width > 0.0 {
            let size = child
                .window()
                .inner_size()
                .map_err(|_| "Missing window size")?;
            let pos = child.position().map_err(|_| "Missing site position")?;
            let gap = f64::from(pos.y) - f64::from(size.height) * top;
            if !(-0.5..=3.0).contains(&gap) {
                return Err("Web account controls overlap or drift from the site");
            }
        }
        if slot > 1 {
            expected = 3;
            if app.get_webview("codex-panel-codex-1").is_none() {
                return Err("Web 1 was discarded during a fast switch");
            }
        }
        if slot == 3 && app.get_webview("codex-panel-codex-2").is_some() {
            return Err("Oldest Web tab was not released");
        }
        if app.windows().len() != 1
            || app.webviews().len() != expected
            || child.window().label() != "main"
        {
            return Err("Expected one window with workspace and at most two sites");
        }
    }
    #[cfg(target_os = "macos")]
    {
        web_chat(app.clone(), 0, Service::Codex, None)
            .await
            .map_err(|_| "Cannot close panel")?;
        tokio::time::sleep(Duration::from_millis(400)).await;
        if app.windows().len() != 1
            || app.webviews().len() != 1
            || app.get_webview("main").is_none()
        {
            return Err("Expected only the main workspace after closing the site");
        }
        println!("Verified Web 1 → 2 → 1 → 3 → 1, panel bounds, eviction and return to chat");
        check_selection(&app).await?;
    }
    Ok(())
}

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "app.pult.inline-probe".into();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = {
        context.config_mut().app.windows[0].url =
            tauri::WebviewUrl::CustomProtocol(FIXTURE.parse().unwrap());
        builder.register_uri_scheme_protocol("pultfixture", |_, _| {
            tauri::http::Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .body(b"<!doctype html><p id=answer>before result after</p>".to_vec())
                .unwrap()
        })
    };
    #[cfg(not(target_os = "macos"))]
    {
        context.config_mut().app.windows[0].url =
            tauri::WebviewUrl::External("about:blank".parse().unwrap());
    }
    builder
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                // Language changes must replace the native menu, never duplicate it.
                for _ in 0..2 {
                    pult_desktop::install_navigation(app.handle())?;
                }
                let items = app.menu().ok_or("Missing Mac menu")?.items()?;
                let mut matching = items
                    .iter()
                    .filter(|item| item.id().as_ref() == "pult.navigation");
                let go = matching
                    .next()
                    .and_then(|item| item.as_submenu())
                    .ok_or("Missing Go menu")?;
                assert!(matching.next().is_none());
                for id in [
                    "chat", "accounts", "web", "ollama", "drafts", "note", "sidebar",
                ] {
                    assert!(go.get(&format!("pult.{id}")).is_some());
                }
                println!("Verified all seven native Mac commands and menu replacement");
            }
            let handle = app.handle().clone();
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_secs(60));
                eprintln!("Inline WebView timed out");
                std::process::exit(1);
            });
            tauri::async_runtime::spawn(async move {
                if let Err(reason) = check(handle).await {
                    eprintln!("{reason}");
                    std::process::exit(1);
                }
                println!("Codex Web opened, hid and resumed in one native window");
                std::process::exit(0);
            });
            Ok(())
        })
        .run(context)
        .unwrap();
}
