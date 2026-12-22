mod chat;
pub mod codex_web;
mod context;
mod domain;
mod external;
mod local_data;
mod ollama;
mod providers;
mod recovery;
mod repository;
mod storage;
#[cfg(test)]
mod tests;
mod theme;
mod transfer;
mod tray;

use chat::{cancel_turn, choose_profile, inspect_profile, login_profile, send_message, Runtime};
use context::{approve_context, Approvals};
use domain::{Change, Failure, Result, Snapshot, Turn};
use repository::{link_repository, repository_status};
use std::{env, fs, path::PathBuf};
use storage::Store;
use tauri::{Manager, State};

async fn worker<T: Send + 'static>(
    state: State<'_, Store>,
    task: impl FnOnce(Store) -> Result<T> + Send + 'static,
) -> Result<T> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || task(store))
        .await
        .map_err(|_| Failure("Не удалось выполнить локальную операцию."))?
}

#[tauri::command]
async fn workspace(state: State<'_, Store>) -> Result<Snapshot> {
    worker(state, |db| db.workspace()).await
}

#[tauri::command]
async fn list_backups(state: State<'_, Store>) -> Result<Vec<recovery::CopyInfo>> {
    worker(state, |db| db.copies()).await
}

#[tauri::command]
async fn backup_workspace(state: State<'_, Store>) -> Result<Vec<recovery::CopyInfo>> {
    worker(state, |db| db.backup()).await
}

#[tauri::command]
async fn restore_workspace(state: State<'_, Store>, id: String, revision: i64) -> Result<()> {
    worker(state, move |db| db.restore(&id, revision)).await
}

#[tauri::command]
async fn apply_change(state: State<'_, Store>, revision: i64, change: Change) -> Result<Snapshot> {
    if matches!(
        change,
        Change::Pin {
            profile: Some(_),
            ..
        }
    ) {
        return Err(Failure("Сначала подтвердите вход в профиль."));
    }
    worker(state, move |db| db.apply(revision, change)).await
}

#[tauri::command]
async fn history(state: State<'_, Store>, chat: String) -> Result<Vec<Turn>> {
    worker(state, move |db| db.history(&chat)).await
}

fn data_dir(key: &str, default: PathBuf) -> std::io::Result<PathBuf> {
    let path = env::var_os(key).map(PathBuf::from).unwrap_or(default);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Data directory must be absolute",
        ))
    }
}

pub fn run() {
    let commands: Box<tauri::ipc::InvokeHandler<tauri::Wry>> = Box::new(tauri::generate_handler![
        workspace,
        list_backups,
        theme::export_theme,
        backup_workspace,
        restore_workspace,
        codex_web::open_codex_web,
        codex_web::web_chat,
        codex_web::resize_web_chat,
        codex_web::pause_web_chat,
        local_data::local_document,
        ollama::ollama_models,
        ollama::ollama_chat,
        tray::connect_tray,
        link_repository,
        repository_status,
        approve_context,
        apply_change,
        history,
        inspect_profile,
        login_profile,
        chat::login_web_profile,
        choose_profile,
        send_message,
        external::record_external_turn,
        cancel_turn
    ]);
    tauri::Builder::default()
        .manage(Runtime::default())
        .manage(Approvals::default())
        .setup(|app| {
            let dir = data_dir("PULT_DESKTOP_DATA_DIR", app.path().app_local_data_dir()?)?;
            let legacy = data_dir("PULT_DATA_DIR", app.path().local_data_dir()?.join("Pult"))?;
            fs::create_dir_all(&dir)?;
            app.manage(Store {
                file: dir.join("desktop.sqlite"),
                source: legacy.join("chat.sqlite"),
            });
            #[cfg(any(windows, target_os = "macos"))]
            let available = tray::install(app).is_ok();
            #[cfg(not(any(windows, target_os = "macos")))]
            let available = false;
            app.manage(tray::Tray::new(available));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(web) = window.get_webview_window(codex_web::LABEL) {
                    let _ = web.destroy();
                }
            }
        })
        .invoke_handler(move |invoke| {
            // The website must never reach project, account, or chat commands.
            invoke.message.webview_ref().label() == "main" && commands(invoke)
        })
        .run(tauri::generate_context!())
        .expect("Pult failed to start");
}
