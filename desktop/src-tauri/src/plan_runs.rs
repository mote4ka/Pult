//! One queue owner per project, across windows and processes. A clock or
//! heartbeat cannot distinguish a sleeping Mac from an abandoned request.
use crate::{
    chat::Runtime,
    domain::{Failure, Result},
    providers::digest,
    storage::Store,
};
use std::{
    collections::HashMap,
    fs::{File, TryLockError},
    sync::{Arc, Mutex},
};
use tauri::State;

const ACCESS: Failure = Failure("Не удалось проверить состояние очереди.");
pub(crate) const BUSY: Failure = Failure("План выполняется в другом окне. Обновите очередь.");
const STALE: Failure = Failure("Сеанс очереди завершён. Обновите план.");

pub(crate) struct Guard(File);

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

// Keep the same inode across restarts. No prompt, token or account on disk.
pub(crate) fn guard(store: &Store, project: &str, exclusive: bool) -> Result<Option<Guard>> {
    let path = store
        .file
        .with_extension(format!("plan-{}.lock", digest(project)));
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| ACCESS)?;
    let result = if exclusive {
        file.try_lock()
    } else {
        file.try_lock_shared()
    };
    match result {
        Ok(()) => Ok(Some(Guard(file))),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(_) => Err(ACCESS),
    }
}

pub(crate) struct Lease {
    project: String,
    view: String,
    _guard: Guard,
    _activity: crate::recovery::Activity,
}

#[derive(Default)]
pub(crate) struct Runs(Mutex<HashMap<String, Arc<Lease>>>);

impl Runs {
    pub(crate) fn begin(&self, store: &Store, project: String, view: String) -> Result<String> {
        let lease = Lease {
            _activity: store.activity(false)?,
            _guard: guard(store, &project, true)?.ok_or(BUSY)?,
            project,
            view,
        };
        let token = uuid::Uuid::new_v4().to_string();
        self.0
            .lock()
            .map_err(|_| ACCESS)?
            .insert(token.clone(), Arc::new(lease));
        Ok(token)
    }

    // Keep an in-flight native request protected even if its webview reloads.
    pub(crate) fn hold(&self, token: &str, project: &str) -> Result<Arc<Lease>> {
        self.0
            .lock()
            .map_err(|_| ACCESS)?
            .get(token)
            .filter(|lease| lease.project == project)
            .cloned()
            .ok_or(STALE)
    }

    pub(crate) fn detach(&self, view: &str) {
        if let Ok(mut runs) = self.0.lock() {
            runs.retain(|_, lease| lease.view != view);
        }
    }
}

#[tauri::command]
pub(crate) fn begin_plan(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    webview: tauri::Webview,
    project: String,
) -> Result<String> {
    runtime.plans.begin(&state, project, webview.label().into())
}

#[tauri::command]
pub(crate) fn end_plan(runtime: State<'_, Runtime>, token: String) -> Result<()> {
    runtime.plans.0.lock().map_err(|_| ACCESS)?.remove(&token);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_process_cannot_take_over_and_exit_releases_its_own_plan() {
        const CHILD: &str = "PULT_TEST_PLAN_CHILD";
        if let Some(dir) = std::env::var_os(CHILD) {
            let root = std::path::PathBuf::from(dir);
            let store = Store {
                file: root.join("db"),
                source: root.join("unused"),
            };
            assert!(guard(&store, "busy", true).unwrap().is_none());
            let _lease = guard(&store, "free", true).unwrap().unwrap();
            std::fs::write(root.join("checked"), "").unwrap();
            // Simulate process loss without running the guard's destructor.
            std::process::exit(0);
        }
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("unused"),
        };
        let _parent = guard(&store, "busy", true).unwrap().unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "plan_runs::tests::another_process_cannot_take_over_and_exit_releases_its_own_plan",
            ])
            .env(CHILD, dir.path())
            .status()
            .unwrap();
        assert!(status.success() && dir.path().join("checked").exists());
        assert!(guard(&store, "free", true).unwrap().is_some());
        assert!(guard(&store, "busy", false).unwrap().is_none());
    }

    #[test]
    fn separate_instances_share_exclusion_until_the_last_worker_exits() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let first = Runs::default();
        let second = Runs::default();
        let token = first.begin(&store, "p".into(), "main".into()).unwrap();
        assert!(second.begin(&store, "p".into(), "other".into()).is_err());
        assert!(second.begin(&store, "other".into(), "other".into()).is_ok());
        assert!(first.hold(&token, "other").is_err());
        assert!(second.hold(&token, "p").is_err());
        let request = first.hold(&token, "p").unwrap();
        first.detach("web-login");
        assert!(first.hold(&token, "p").is_ok());
        first.detach("main");
        assert!(first.hold(&token, "p").is_err());
        assert!(guard(&store, "p", false).unwrap().is_none());
        drop(request);
        assert!(second.begin(&store, "p".into(), "other".into()).is_ok());
        drop(second);
        assert!(guard(&store, "p", false).unwrap().is_some());
    }
}
