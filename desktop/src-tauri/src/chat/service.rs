//! An opt-in per-workspace dispatcher. Only paths cross the bootstrap pipe.
//! Individual requests still run in isolated workers with normal permissions.
use super::{night, queue, Store};
use crate::domain::{Failure, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};

const FAILED: Failure = Failure("Could not start Pult Service.");

#[derive(Serialize, Deserialize)]
struct Boot {
    file: PathBuf,
    source: PathBuf,
}

pub(crate) fn startup(store: Store) {
    if !store.file.with_extension("night").exists() {
        return;
    }
    std::thread::spawn(move || {
        if night::on_startup(&store).unwrap_or(false) {
            let _ = start(&store);
        }
    });
}

// Polling must never re-enable a revoked host. Limit relaunches if the
// companion repeatedly fails to start (e.g. a transient filesystem error).
pub(super) fn recover(store: &Store) {
    use std::sync::atomic::{AtomicI64, Ordering};
    static LAST: AtomicI64 = AtomicI64::new(0);
    let at = crate::providers::now();
    let previous = LAST.load(Ordering::Relaxed);
    if at.abs_diff(previous) >= 60
        && LAST
            .compare_exchange(previous, at, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
    {
        let _ = start(store);
    }
}

pub(super) fn start(store: &Store) -> Result<()> {
    if !night::desired(store)? || night::watch(store).is_ok() {
        return Ok(());
    }
    let mut cmd = Command::new(crate::companion::prepare(store)?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .arg("--pult-service")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    let pipe = child.stdin.take().ok_or(FAILED)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    serde_json::to_writer(
        pipe,
        &Boot {
            file: store.file.clone(),
            source: store.source.clone(),
        },
    )
    .map_err(|_| FAILED)
}

pub(crate) fn main() {
    let Ok(boot) = serde_json::from_reader::<_, Boot>(std::io::stdin().lock().take(65536)) else {
        return;
    };
    if !boot.file.is_absolute() || !boot.source.is_absolute() {
        return;
    }
    let store = Store {
        file: boot.file,
        source: boot.source,
    };
    // A quick disable + enable can overlap the previous worker's last tick.
    // Wait for that lock only while the host actually needs a dispatcher.
    for _ in 0..40 {
        if !night::desired(&store).unwrap_or(false) {
            return;
        }
        if let Ok(_lock) = queue::chat_guard(&store, "__night_dispatch__") {
            tauri::async_runtime::block_on(async {
                let mut failures = 0;
                loop {
                    match night::desired(&store) {
                        Ok(false) => break,
                        Ok(true) => {
                            if night::tick(&store).await.is_ok() {
                                failures = 0;
                            } else {
                                failures += 1;
                            }
                        }
                        Err(_) => failures += 1,
                    }
                    // A broken or inaccessible database must not spin forever.
                    if failures >= 10 {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
            });
            return;
        }
        if night::watch(&store).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}
