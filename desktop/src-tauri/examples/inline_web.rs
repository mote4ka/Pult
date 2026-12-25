//! Exercise the native child lifecycle on disposable runners, without a login or project database.
use pult_desktop::codex_web::{pause_web_chat, web_action, web_chat, Action, Bounds, Service};
use std::time::Duration;
use tauri::Manager;

async fn check(app: tauri::AppHandle) -> Result<(), &'static str> {
    for (width, action) in [
        (0.8, None),
        (0.8, Some(Action::Device)),
        (0.0, None),
        (0.6, None),
        (0.6, Some(Action::Home)),
        (0.0, None),
    ] {
        if width > 0.0 {
            let bounds = Bounds {
                left: 0.16,
                top: 0.22,
                right: 0.16 + width,
                bottom: 0.95,
            };
            web_chat(app.clone(), 1, Service::Codex, Some(bounds))
                .await
                .map_err(|_| "Cannot show panel")?;
            if let Some(action) = action {
                web_action(app.clone(), Service::Codex, 1, action)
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
            .get_webview("codex-panel-codex-1")
            .ok_or("Missing site")?;
        if app.windows().len() != 1 || app.webviews().len() != 2 || child.window().label() != "main"
        {
            return Err("Expected one window with workspace and site");
        }
    }
    Ok(())
}

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "app.pult.inline-probe".into();
    context.config_mut().app.windows[0].url =
        tauri::WebviewUrl::External("about:blank".parse().unwrap());
    tauri::Builder::default()
        .setup(|app| {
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
