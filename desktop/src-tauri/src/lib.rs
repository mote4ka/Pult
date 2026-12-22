mod attachments;
mod changes;
mod chat;
mod context;
mod context_log;
mod domain;
mod files;
mod language;
mod permissions;
mod project_tools;
mod providers;
mod recovery;
mod repository;
mod storage;
#[cfg(test)]
mod tests;
mod theme;
mod transfer;
mod tray;
mod updates;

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
async fn apply_change(
    state: State<'_, Store>,
    revision: i64,
    change: Change,
    folder: Option<String>,
    pending: State<'_, std::sync::Arc<files::PendingFolder>>,
) -> Result<Snapshot> {
    if matches!(
        change,
        Change::Pin {
            profile: Some(_),
            ..
        }
    ) {
        return Err(Failure("Сначала подтвердите вход в профиль."));
    }
    let selected = pending.inner().clone();
    worker(state, move |db| {
        if let Some(token) = folder {
            let Change::CreateProject { name } = change else {
                return Err(Failure("Папку можно выбрать только для нового проекта."));
            };
            return selected.create(&db, revision, name, token);
        }
        let _idle = if matches!(
            change,
            Change::UnlinkFiles { .. } | Change::DeleteChat { .. } | Change::DeleteProject { .. }
        ) {
            Some(db.activity(true)?)
        } else {
            None
        };
        db.apply(revision, change)
    })
    .await
}

#[tauri::command]
async fn history(state: State<'_, Store>, chat: String) -> Result<Vec<Turn>> {
    worker(state, move |db| db.history(&chat)).await
}

fn data_dir(key: &str, default: impl FnOnce() -> tauri::Result<PathBuf>) -> tauri::Result<PathBuf> {
    // An isolated profile may have no platform data directory at all.
    let path = match env::var_os(key) {
        Some(path) => PathBuf::from(path),
        None => default()?,
    };
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Data directory must be absolute",
        )
        .into())
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<updates::Updates>().installing() {
                    api.prevent_close();
                }
            }
        })
        .manage(std::sync::Arc::new(files::PendingFolder::default()))
        .manage(Runtime::default())
        .manage(Approvals::default())
        .setup(|app| {
            let dir = data_dir("PULT_DESKTOP_DATA_DIR", || app.path().app_local_data_dir())?;
            let legacy = data_dir("PULT_DATA_DIR", || {
                Ok(app.path().local_data_dir()?.join("Pult"))
            })?;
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
        .invoke_handler(tauri::generate_handler![
            workspace,
            list_backups,
            updates::check_update,
            updates::install_update,
            theme::export_theme,
            backup_workspace,
            restore_workspace,
            tray::connect_tray,
            language::configure_language,
            link_repository,
            permissions::save_permissions,
            permissions::answer_permission,
            files::link_files,
            files::pick_project_folder,
            repository_status,
            approve_context,
            apply_change,
            history,
            attachments::preview_image,
            changes::preview_change,
            providers::local::list_codex_threads,
            providers::local::read_codex_thread,
            chat::send_codex_thread,
            chat::steer::steer_turn,
            inspect_profile,
            providers::installer::install_codex_cli,
            login_profile,
            choose_profile,
            send_message,
            cancel_turn
        ])
        .run(tauri::generate_context!())
        .expect("Pult failed to start");
}
