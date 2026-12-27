//! Run with --features tauri/custom-protocol after npm run build:web.
//! This executable never opens the production database or starts Codex.
#[cfg(any(windows, target_os = "macos"))]
#[path = "../src/language.rs"]
mod language;
#[cfg(any(windows, target_os = "macos"))]
#[path = "../src/tray.rs"]
mod tray;

#[cfg(any(windows, target_os = "macos"))]
mod probe {
    use super::tray;
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};
    use tauri::Manager;
    use tokio::time::sleep;

    static READS: AtomicUsize = AtomicUsize::new(0);

    #[tauri::command]
    fn workspace() -> Value {
        let profiles = ["a", "b"].map(|id| {
            json!({"id":id, "name":id, "provider":"codex",
            "enabled":true, "eventKind":null, "eventDate":null})
        });
        json!({"revision":1,"imported":false,"sourceAvailable":false,"profiles":profiles,
            "projects":[{"id":"atlas","name":crate::language::starter_project(),"allowed":[],"restricted":false,
                "note":"","folder":null,"blocked":[],"policy":0,"pinned":null,"turns":0}],
            "chats":[{"id":"chat","project":"atlas","title":"","pinned":false,"archived":false,
                "turns":0,"model":null,"effort":null,"task":{"goal":"","decisions":"","next":""}}]})
    }

    #[tauri::command]
    fn inspect_profile(profile: String) -> Value {
        READS.fetch_add(1, Ordering::Relaxed);
        json!({"user":profile,"identity":profile,"version":"1","ready":true,"models":[],
            "plan":"test","space":"","windows":[],"checkedAt":0,"login":null,"reason":""})
    }

    #[tauri::command]
    fn choose_profile(choice: Value) -> Value {
        json!([
            workspace(),
            inspect_profile(choice["profile"].as_str().unwrap().to_owned())
        ])
    }

    #[tauri::command]
    fn history() -> Value {
        json!([])
    }

    #[tauri::command]
    async fn action(app: tauri::AppHandle, name: String) -> Result<Value, String> {
        let window = app.get_webview_window("main").unwrap();
        match name.as_str() {
            "reads" => Ok(json!(READS.load(Ordering::Relaxed))),
            "cycle" => {
                tray::dispatch(&app, "hide");
                sleep(Duration::from_millis(50)).await;
                if window.is_visible().unwrap() {
                    return Err("Window did not hide".into());
                }
                let start = Instant::now();
                tray::dispatch(&app, "show");
                while !window.is_visible().unwrap() {
                    if start.elapsed() > Duration::from_secs(3) {
                        return Err("Window did not reappear".into());
                    }
                    sleep(Duration::from_millis(5)).await;
                }
                Ok(json!(start.elapsed().as_secs_f64() * 1000.0))
            }
            "idle" => {
                tray::dispatch(&app, "hide");
                sleep(Duration::from_secs(1)).await;
                let output = std::process::Command::new("pwsh")
                    .env("PROBE_ID", std::process::id().to_string())
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        include_str!("daily/idle.ps1"),
                    ])
                    .output()
                    .map_err(|e| e.to_string())?;
                if !output.status.success() {
                    return Err(String::from_utf8_lossy(&output.stderr).into_owned());
                }
                serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
            }
            "search" | "accounts" | "refresh" => {
                tray::dispatch(&app, &name);
                Ok(Value::Null)
            }
            _ => Err("Unknown probe command".into()),
        }
    }

    #[tauri::command]
    fn finish(app: tauri::AppHandle, result: Value) {
        println!("DAILY {result}");
        app.exit(i32::from(result.get("error").is_some()));
    }

    pub fn run() {
        let mut context = tauri::generate_context!();
        context.config_mut().identifier = "app.pult.daily-probe".into();
        tauri::Builder::default()
            .setup(|app| {
                tray::install(app)?;
                app.manage(tray::Tray::new(true));
                assert!(app.tray_by_id("pult").is_some());
                std::thread::spawn(|| {
                    std::thread::sleep(Duration::from_secs(100));
                    eprintln!("Daily probe timed out");
                    std::process::exit(1)
                });
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                workspace,
                history,
                inspect_profile,
                choose_profile,
                action,
                finish,
                tray::connect_tray,
                tray::set_winter_icon,
                crate::language::configure_language
            ])
            .on_page_load(|view, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    view.eval(include_str!("daily/probe.js")).unwrap();
                }
            })
            .run(context)
            .unwrap();
    }
}

fn main() {
    #[cfg(any(windows, target_os = "macos"))]
    probe::run()
}
