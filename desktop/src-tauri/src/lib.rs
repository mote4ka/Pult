mod agent_images;
mod analytics;
mod attachments;
mod changes;
mod chat;
pub mod codex_web;
mod companion;
mod context;
mod context_log;
mod deepseek;
mod domain;
mod editor;
mod external;
mod files;
mod language;
mod library;
mod local_data;
mod memory;
mod ollama;
mod permissions;
mod personal_memory;
mod plan_runs;
mod project_tools;
mod providers;
mod proxy;
mod quick_actions;
mod reader;
mod recovery;
mod repository;
mod schedules;
mod screenshot;
mod step_checks;
mod step_files;
mod storage;
#[cfg(test)]
mod tests;
mod theme;
mod transfer;
mod tray;
#[cfg(target_os = "macos")]
pub use tray::install_navigation;
mod updates;
mod workbench;
mod writers;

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
async fn usage_report(
    state: State<'_, Store>,
    midnights: Vec<i64>,
) -> Result<Vec<analytics::UsageRow>> {
    worker(state, move |db| db.usage_report(&midnights)).await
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
async fn tasks_succeeded(
    state: State<'_, Store>,
    project: String,
    tasks: Vec<(String, String)>,
) -> Result<bool> {
    worker(state, move |store| {
        completed_tasks(&store, &project, &tasks)
    })
    .await
}

fn completed_tasks(store: &Store, project: &str, tasks: &[(String, String)]) -> Result<bool> {
    if tasks.is_empty() || tasks.len() > 16 {
        return Ok(false);
    }
    let mut db = store.open()?;
    let tx = db.transaction()?;
    let mut done = tx.prepare(
        "SELECT EXISTS(SELECT 1 FROM operations o JOIN turns t ON t.id=o.turn_id
        WHERE o.id=?1 AND t.chat=?2 AND t.project=?3 AND t.state='done')",
    )?;
    for (chat, op) in tasks {
        if !done.query_row(rusqlite::params![op, chat, project], |row| {
            row.get::<_, bool>(0)
        })? {
            return Ok(false);
        }
    }
    Ok(true)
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
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pult-service")) {
        chat::service::main();
        return;
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pult-telegram")) {
        chat::telegram::main();
        return;
    }
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pult-play-completion"))
    {
        chat::sound::play_worker_sound();
        return;
    }
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pult-update-watch")) {
        updates::watch::run();
        return;
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pult-agent")) {
        chat::background::main();
        return;
    }
    let commands: Box<tauri::ipc::InvokeHandler<tauri::Wry>> = Box::new(tauri::generate_handler![
        workspace,
        external::record_external_turn,
        reader::read_public_page,
        codex_web::open_codex_web,
        codex_web::web_chat,
        codex_web::web_action,
        #[cfg(target_os = "macos")]
        codex_web::selection::web_selection,
        codex_web::pause_web_chat,
        codex_web::resize_web_chat,
        local_data::local_document,
        plan_runs::begin_plan,
        step_files::plan_files,
        step_files::check_plan_file,
        plan_runs::end_plan,
        personal_memory::personal_memory,
        quick_actions::quick_actions,
        quick_actions::run_quick_action,
        providers::assistant_api::assistant_connection,
        tray::set_winter_icon,
        agent_images::agent_image,
        chat::codex_skills,
        library::shared_skills,
        library::local::local_skills,
        library::local::skill_repo_index,
        chat::sync_shared_skills,
        library::github::search_skill_repos,
        library::github::skill_repo_info,
        library::preview_skills,
        library::disk::preview_disk_skills,
        library::discard_skill_preview,
        library::install_skills,
        library::remove_skills,
        chat::team::orchestrate,
        chat::team::apply_team,
        chat::team::discard_team,
        memory::project_memory,
        memory::source::memory_source,
        ollama::ollama_models,
        ollama::ollama_chat,
        proxy::test_proxy,
        proxy::proxy_login,
        editor::search_project,
        editor::edit_project_file,
        editor::check_project_file,
        workbench::browse_project,
        workbench::git_overview,
        workbench::git_patch,
        workbench::git_apply,
        list_backups,
        updates::startup_ready,
        updates::check_update,
        updates::install_update,
        #[cfg(windows)]
        updates::local::pick_local_update,
        #[cfg(windows)]
        updates::local::install_local_update,
        theme::export_theme,
        backup_workspace,
        restore_workspace,
        tray::connect_tray,
        language::configure_language,
        link_repository,
        permissions::save_permissions,
        permissions::answer_permission,
        files::link_files,
        files::detach_folder,
        files::pick_project_folder,
        repository_status,
        approve_context,
        apply_change,
        history,
        tasks_succeeded,
        schedules::schedules,
        usage_report,
        attachments::preview_image,
        screenshot::capture_screenshot,
        changes::preview_change,
        providers::local::list_codex_threads,
        providers::local::read_codex_thread,
        chat::telegram::telegram,
        chat::sound::completion_sound,
        chat::sound::preview_completion_sound,
        chat::send_codex_thread,
        chat::steer::steer_turn,
        inspect_profile,
        providers::installer::install_codex_cli,
        login_profile,
        choose_profile,
        chat::background::start_agent,
        chat::background::attach_agent,
        chat::night::night_status,
        chat::queue::agent_capacity,
        chat::queue::agent_tasks,
        chat::queue::cancel_agent,
        send_message,
        chat::consultation::approve_consultation,
        chat::consultation::consult,
        cancel_turn
    ]);
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.manage(updates::local::Selection::default());
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .on_page_load(|view, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                view.state::<Runtime>().plans.detach(view.label());
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Runtime>().plans.detach(window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<updates::Updates>().installing() {
                    api.prevent_close();
                }
            }
        })
        .manage(std::sync::Arc::new(files::PendingFolder::default()))
        .manage(library::Library::default())
        .manage(Runtime::default())
        .manage(Approvals::default())
        .manage(chat::consultation::Consent::default())
        .manage(chat::team::Board::default())
        .setup(|app| {
            let dir = data_dir("PULT_DESKTOP_DATA_DIR", || app.path().app_local_data_dir())?;
            let legacy = data_dir("PULT_DATA_DIR", || {
                Ok(app.path().local_data_dir()?.join("Pult"))
            })?;
            fs::create_dir_all(&dir)?;
            let store = Store {
                file: dir.join("desktop.sqlite"),
                source: legacy.join("chat.sqlite"),
            };
            chat::telegram::startup(store.clone());
            chat::service::startup(store.clone());
            app.manage(store);
            #[cfg(any(windows, target_os = "macos"))]
            let available = tray::install(app).is_ok();
            #[cfg(not(any(windows, target_os = "macos")))]
            let available = false;
            app.manage(tray::Tray::new(available));
            Ok(())
        })
        .invoke_handler(move |invoke| {
            invoke.message.webview_ref().label() == "main" && commands(invoke)
        })
        .run(tauri::generate_context!())
        .expect("Pult failed to start");
}

#[test]
fn task_dependencies_require_the_exact_successful_operation() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("test.sqlite"),
        source: dir.path().join("unused"),
    };
    store.workspace().unwrap();
    store.open().unwrap().execute_batch("INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
      VALUES(1,'first','codex','test','q','','a','done','',1,'first'),
            (2,'first','codex','test','q','','','stopped','',2,'first');
      INSERT INTO operations VALUES('one',1),('two',2);").unwrap();
    let a = ("first".to_owned(), "one".to_owned());
    let b = ("first".to_owned(), "two".to_owned());
    assert!(completed_tasks(&store, "first", std::slice::from_ref(&a)).unwrap());
    assert!(!completed_tasks(&store, "other", std::slice::from_ref(&a)).unwrap());
    assert!(!completed_tasks(&store, "first", &[a, b]).unwrap());
}
