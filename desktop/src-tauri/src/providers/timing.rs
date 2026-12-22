//! Diagnostics are opt-in. Never log RPC arguments, replies, paths or identities.
use crate::domain::{Failure, Result};
use std::{future::Future, time::Duration};
use tokio::time::{timeout, Instant};

pub(super) const PREPARE: Duration = Duration::from_secs(45);
pub(super) const IDLE: Duration = Duration::from_secs(600);

pub(crate) async fn measure<T>(
    stage: &'static str,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    let start = Instant::now();
    let result = work.await;
    if std::env::var_os("PULT_CLI_TIMINGS").is_some() {
        eprintln!(
            "Pult CLI {stage} {} ms {}",
            start.elapsed().as_millis(),
            if result.is_ok() { "ok" } else { "failed" }
        );
    }
    result
}

// Each preparation RPC has its own budget. A slow quota read must not consume
// the wait for a later model lookup or a local thread's head check.
pub(super) async fn bounded<T>(
    stage: &'static str,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    let (duration, message) = match stage {
        "--version" => (PREPARE, "Codex CLI version check timed out."),
        "initialize" => (PREPARE, "Codex CLI startup timed out."),
        "config/read" => (PREPARE, "Codex configuration check timed out."),
        "account/read" => (PREPARE, "Codex account check timed out."),
        "account/rateLimits/read" => (PREPARE, "Codex quota check timed out."),
        "model/list" => (PREPARE, "Codex model list timed out."),
        "thread/read" | "thread/turns/list" | "thread/list" => {
            (PREPARE, "Codex history check timed out.")
        }
        "thread/start" | "thread/resume" => (IDLE, "Codex timed out opening the chat."),
        _ => (PREPARE, "Codex CLI did not respond in time."),
    };
    measure(stage, async {
        timeout(duration, work)
            .await
            .map_err(|_| Failure(message))?
    })
    .await
}
