//! Google Antigravity's ACP stdio server. No Codex configuration, prompts,
//! account identifiers, drafts or tool grants are forwarded to this client.
mod acp;

use super::{Runtime, Slot};
use crate::{
    domain::{Failure, Result},
    permissions::{effective, full_access, Mode, Right},
    providers::digest,
    storage::Store,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::{process::Command, sync::mpsc, time::timeout};

pub(crate) const CREATE: &str = "CREATE TABLE IF NOT EXISTS agy_sessions (
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    session TEXT NOT NULL, scope TEXT NOT NULL, title TEXT NOT NULL,
    updated INTEGER NOT NULL, PRIMARY KEY(project,session))";
const ACCESS: Failure = Failure("agy-access");
const OFFLINE: Failure = Failure("agy-offline");
const AUTH: Failure = Failure("agy-login");
const BUSY: Failure = Failure("agy-busy");
const STALE: Failure = Failure("agy-stale");
const PROTOCOL: Failure = Failure("agy-protocol");
const TIMED_OUT: Failure = Failure("agy-timeout");
const MISSING: Failure = Failure("agy-missing");

#[derive(Serialize)]
pub(crate) struct Saved {
    id: String,
    title: String,
    folder: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    version: Option<String>,
    signed_in: bool,
    allowed: bool,
    needs_consent: bool,
    can_link: bool,
    sessions: Vec<Saved>,
}

// Only the first explicitly connected root can be used. Never take a path
// or a CLI option from the webview. A replaced directory invalidates the link.
fn scope(
    store: &Store,
    project: &str,
    policy: i64,
    folder: bool,
    consent: bool,
) -> Result<(String, Option<PathBuf>)> {
    let db = store.open()?;
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND policy=?2)",
        params![project, policy],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(STALE);
    }
    let rules = effective(&db, project)?;
    if rules[&Right::Network] == Mode::Deny || rules[&Right::Terminal] == Mode::Deny {
        return Err(ACCESS);
    }
    if !consent && (rules[&Right::Network] == Mode::Ask || rules[&Right::Terminal] == Mode::Ask) {
        return Err(ACCESS);
    }
    if !folder {
        return Ok(("empty".into(), None));
    }
    if !full_access(&rules) {
        return Err(ACCESS);
    }
    let area = store.file_area(project)?.ok_or(ACCESS)?;
    if area.policy != policy {
        return Err(STALE);
    }
    let root = &area.grant.roots[0];
    Ok((
        digest(&format!("{}\0{}", root.path, root.fingerprint)),
        Some(area.root),
    ))
}

fn executable() -> Result<PathBuf> {
    let mut paths = Vec::new();
    #[cfg(windows)]
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        paths.push(PathBuf::from(local).join("agy/bin"));
    }
    if let Some(home) = env::home_dir() {
        paths.push(home.join(".local/bin"));
        paths.push(home.join(".agy/bin"));
    }
    paths.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
    #[cfg(not(windows))]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    let binary = if cfg!(windows) { "agy.exe" } else { "agy" };
    paths
        .into_iter()
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(binary))
        .find(|p| p.is_file())
        .ok_or(MISSING)
}

fn command(exe: &Path, cwd: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.env_clear()
        .current_dir(cwd)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    // Keep platform services (keychain, browser login, OS proxy) available.
    // In particular, never silently select an API key from Pult's environment.
    for key in [
        "PATH",
        "SystemRoot",
        "WINDIR",
        "ComSpec",
        "PATHEXT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "HOME",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "USERNAME",
        "USER",
        "LANG",
        "LC_ALL",
        "SHELL",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "XDG_CONFIG_HOME",
        "DBUS_SESSION_BUS_ADDRESS",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd
}

async fn signed_in(exe: &Path, cwd: &Path) -> Result<bool> {
    let status = timeout(
        Duration::from_secs(12),
        command(exe, cwd).args(["login", "--status"]).status(),
    )
    .await
    .map_err(|_| TIMED_OUT)?
    .map_err(|_| OFFLINE)?;
    match status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(OFFLINE),
    }
}

fn saved(store: &Store, project: &str, root: Option<&str>) -> Result<Vec<Saved>> {
    let db = store.open()?;
    let mut q = db.prepare(
        "SELECT session,title,scope FROM agy_sessions WHERE project=?1 AND
        (scope='empty' OR scope=?2) ORDER BY updated DESC,rowid DESC LIMIT 100",
    )?;
    let rows = q.query_map(params![project, root], |row| {
        Ok(Saved {
            id: row.get(0)?,
            title: row.get(1)?,
            folder: row.get::<_, String>(2)? != "empty",
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[tauri::command]
pub(crate) async fn agy_status(
    state: State<'_, Store>,
    project: String,
    policy: i64,
    consent: bool,
) -> Result<Status> {
    let _active = state.activity(false)?;
    let allowed = scope(&state, &project, policy, false, true).is_ok();
    let needs_consent = allowed && scope(&state, &project, policy, false, consent).is_err();
    let root = scope(&state, &project, policy, true, consent)
        .ok()
        .map(|r| r.0);
    let mut info = Status {
        version: None,
        signed_in: false,
        allowed,
        needs_consent,
        can_link: root.is_some(),
        sessions: vec![],
    };
    let Ok(exe) = executable() else {
        return Ok(info);
    };
    if !allowed || needs_consent {
        return Ok(info);
    }
    let temp = tempfile::tempdir().map_err(|_| OFFLINE)?;
    let output = timeout(
        Duration::from_secs(10),
        command(&exe, temp.path())
            .arg("--version")
            .stdout(Stdio::piped())
            .output(),
    )
    .await
    .map_err(|_| TIMED_OUT)?
    .map_err(|_| OFFLINE)?;
    let version = String::from_utf8_lossy(&output.stdout);
    info.version = version
        .split_whitespace()
        .map(|v| v.trim_start_matches('v'))
        .find(|v| v.len() <= 60 && semver::Version::parse(v).is_ok())
        .map(String::from);
    if !output.status.success() || info.version.is_none() {
        return Err(PROTOCOL);
    }
    info.signed_in = signed_in(&exe, temp.path()).await?;
    if info.signed_in {
        info.sessions = saved(&state, &project, root.as_deref())?;
    }
    Ok(info)
}

#[tauri::command]
pub(crate) fn agy_install_guide() -> Result<()> {
    open::that("https://antigravity.google/product/antigravity-cli/").map_err(|_| OFFLINE)
}

#[tauri::command]
pub(crate) async fn agy_login(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    project: String,
    policy: i64,
    consent: bool,
    operation: String,
) -> Result<()> {
    let _activity = state.activity(false)?;
    let (_registration, stop) = runtime.register(Slot::Antigravity, "antigravity", &operation)?;
    scope(&state, &project, policy, false, consent)?;
    let exe = executable()?;
    let temp = tempfile::tempdir().map_err(|_| OFFLINE)?;
    let mut cmd = command(&exe, temp.path());
    cmd.arg("login");
    tokio::select! {
        biased;
        _=stop=>Err(super::STOP),
        result=timeout(super::LOGIN_TIMEOUT,cmd.status())=>{
            if result.map_err(|_|TIMED_OUT)?.map_err(|_|OFFLINE)?.success() {Ok(())} else { Err(AUTH) }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Input {
    Prompt { text: String },
    Select { key: String, value: String },
    Respond { ticket: String, allow: bool },
    Stop,
    Close,
}

#[derive(Default)]
pub(crate) struct Bridge(Mutex<Option<(String, mpsc::Sender<Input>)>>);

struct Registration<'a>(&'a Bridge);
impl Drop for Registration<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0 .0.lock() {
            *slot = None;
        }
    }
}

#[tauri::command]
pub(crate) fn agy_input(bridge: State<'_, Bridge>, operation: String, input: Input) -> Result<()> {
    let slot = bridge.0.lock().map_err(|_| OFFLINE)?;
    let (_, sender) = slot
        .as_ref()
        .filter(|(id, _)| id == &operation)
        .ok_or(OFFLINE)?;
    sender.try_send(input).map_err(|_| BUSY)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Connection {
    project: String,
    policy: i64,
    operation: String,
    folder: bool,
    consent: bool,
    session: Option<String>,
}

impl Connection {
    fn validate(&self, store: &Store) -> Result<(String, Option<PathBuf>)> {
        let binding = scope(store, &self.project, self.policy, self.folder, self.consent)?;
        if let Some(id) = &self.session {
            if !store.open()?.query_row(
                "SELECT EXISTS(SELECT 1 FROM agy_sessions WHERE
                project=?1 AND session=?2 AND scope=?3)",
                params![self.project, id, binding.0],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(STALE);
            }
        }
        Ok(binding)
    }
    fn remember(&self, store: &Store, binding: &str, session: &str, text: &str) -> Result<()> {
        let title = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(80)
            .collect::<String>();
        if store.open()?.execute(
            "INSERT INTO agy_sessions (project,session,scope,title,updated)
            VALUES (?1,?2,?3,?4,unixepoch()) ON CONFLICT(project,session) DO UPDATE SET
            updated=excluded.updated WHERE scope=excluded.scope",
            params![self.project, session, binding, title],
        )? != 1
        {
            return Err(STALE);
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn agy_connect(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    bridge: State<'_, Bridge>,
    request: Connection,
    stream: Channel<Value>,
) -> Result<()> {
    let _active = state.activity(false)?;
    let (_registration, stop) =
        runtime.register(Slot::Antigravity, "antigravity", &request.operation)?;
    let (sender, rx) = mpsc::channel(16);
    *bridge.0.lock().map_err(|_| BUSY)? = Some((request.operation.clone(), sender));
    let _guard = Registration(&bridge);
    let (binding, root) = request.validate(&state)?;
    let temp = tempfile::tempdir().map_err(|_| OFFLINE)?;
    let exe = executable()?;
    let cwd = root.as_deref().unwrap_or(temp.path());
    let run = async {
        if !signed_in(&exe, temp.path()).await? {
            return Err(AUTH);
        }
        if request.validate(&state)?.0 != binding {
            return Err(STALE);
        }
        let mut cmd = command(&exe, cwd);
        cmd.args([
            "acp",
            "--stdio",
            "--disable-telemetry",
            "--sandbox",
            "--include-default-customizations=false",
        ]);
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| OFFLINE)?;
        let mut connection = acp::Client::new(&request, &state, binding, stream);
        let result = connection
            .run(
                child.stdout.take().ok_or(OFFLINE)?,
                child.stdin.take().ok_or(OFFLINE)?,
                rx,
                cwd,
            )
            .await;
        if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
        result
    };
    tokio::select! {
        biased;
        _=stop=>Err(super::STOP),
        result=run=>result
    }
}
