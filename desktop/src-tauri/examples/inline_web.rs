//! Exercise the native child lifecycle on disposable runners, without a login or project database.
#[path = "../src/codex_web.rs"]
mod codex_web;

use codex_web::{codex_web, Action, Bounds};
use std::time::Duration;
use tauri::{ipc::Channel, Manager};

async fn check(app: tauri::AppHandle) -> Result<(), &'static str> {
    let main = app.get_webview("main").ok_or("Missing workspace")?;
    for (width, action) in [
        (850.0, Action::Layout),
        (850.0, Action::Device),
        (0.0, Action::Layout),
        (620.0, Action::Layout),
        (620.0, Action::Home),
        (0.0, Action::Layout),
    ] {
        let bounds = (width > 0.0).then_some(Bounds {
            x: 250.0,
            y: 50.0,
            width,
            height: 470.0,
        });
        codex_web(main.clone(), bounds, action, Channel::new(|_| Ok(())))
            .await
            .map_err(|_| "Failed to position Codex Web")?;
        tokio::time::sleep(Duration::from_millis(400)).await;
        let child = app.get_webview("codex-web").ok_or("Missing site")?;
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
