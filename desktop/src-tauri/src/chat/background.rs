//! Each worker accepts one request through its parent pipe. Once detached,
//! only the private local link can replay that turn or relay its controls.
use super::{queue, reconnect, steer, Approvals, Request, Runtime, Store, BUSY, STALE, STOP};
use crate::{
    context::Review,
    domain::{Failure, Result},
    permissions::Answer,
    providers::Event,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, Write},
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    State,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, oneshot},
};

const LOST: Failure =
    Failure("Связь с фоновым агентом потеряна. Перед повтором проверьте список задач и чат.");

#[derive(Serialize, Deserialize)]
struct Start {
    // Bootstrap pipe only. This field is never part of a Request, database or replay packet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    assistant: Option<crate::providers::assistant_api::Ticket>,
    file: PathBuf,
    source: PathBuf,
    language: String,
    #[serde(default)]
    notify: bool,
    #[serde(default)]
    remote: Option<super::telegram::Permit>,
    #[serde(default)]
    night: Option<super::night::Mode>,
    request: Request,
    review: Option<Review>,
}

#[derive(Serialize, Deserialize)]
pub(crate) enum Control {
    Stop,
    Steer(steer::Message),
    Permission { id: String, decision: Answer },
}

#[derive(Serialize, Deserialize)]
pub(super) enum Packet {
    Event(Value),
    Change(String, String),
    Reply(u64, Option<String>),
    End(Option<String>),
}

type Response = oneshot::Sender<Result<()>>;

#[derive(Clone)]
pub(crate) struct Proxy(mpsc::Sender<(Control, Response)>);

impl Proxy {
    pub(crate) async fn call(&self, control: Control) -> Result<()> {
        let (send, receive) = oneshot::channel();
        self.0.try_send((control, send)).map_err(|_| LOST)?;
        receive.await.map_err(|_| LOST)?
    }
}

#[derive(Default)]
pub(crate) struct Workers(Mutex<HashMap<String, Proxy>>);

impl Workers {
    pub(crate) fn get(&self, op: &str) -> Result<Option<Proxy>> {
        Ok(self.0.lock().map_err(|_| LOST)?.get(op).cloned())
    }
}

struct Link<'a>(&'a Workers, String);
impl Drop for Link<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.0 .0.lock() {
            map.remove(&self.1);
        }
    }
}

async fn send_line(
    input: &mut (impl tokio::io::AsyncWrite + Unpin),
    value: &impl Serialize,
) -> Result<()> {
    let mut line = serde_json::to_vec(value).map_err(|_| LOST)?;
    line.push(b'\n');
    input.write_all(&line).await.map_err(|_| LOST)
}

fn reply_error(message: String) -> Failure {
    if message == "Codex received the follow-up, but Pult could not save it." {
        Failure("Codex received the follow-up, but Pult could not save it.")
    } else if message == steer::UNCONFIRMED.0 {
        steer::UNCONFIRMED
    } else {
        Failure("Запрос отклонён или устарел.")
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn start_agent(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Request,
    approvals: State<'_, Approvals>,
    stream: Channel<Value>,
    notify: Option<bool>,
    night: Option<bool>,
    pool: Option<Vec<super::night::pool::Target>>,
) -> std::result::Result<(), String> {
    let mut request = request;
    let _activity = state.activity(false)?;
    let _profile = queue::profile_guard(&state, &request.profile, false)?;
    request.authorize_context(&approvals)?;
    request.prompt()?;
    state.cursor(&request)?;
    let op = request.operation.clone();
    let (_registration, stop) = runtime.register_chat(&request.chat, &request.profile, &op)?;
    let (tx, controls) = mpsc::channel(8);
    runtime
        .workers
        .0
        .lock()
        .map_err(|_| BUSY)?
        .insert(op.clone(), Proxy(tx));
    let _link = Link(&runtime.workers, op);
    let start = Start {
        assistant: request
            .helper
            .as_ref()
            .map(|h| h.ticket(&runtime.assistants))
            .transpose()?
            .flatten(),
        notify: notify.unwrap_or(false),
        remote: None,
        night: if night == Some(true) {
            Some(super::night::pool::arm(
                &state,
                &runtime,
                &request,
                pool.unwrap_or_default(),
            )?)
        } else {
            None
        },
        file: state.file.clone(),
        source: state.source.clone(),
        language: crate::language::label("en", "ru", "zh-CN").into(),
        review: request.review.take(),
        request,
    };
    let store = state.inner().clone();
    let path = tauri::async_runtime::spawn_blocking(move || crate::companion::prepare(&store))
        .await
        .map_err(|_| LOST)??;
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .arg("--pult-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(false)
        .spawn()
        .map_err(|_| LOST)?;
    let mut input = child.stdin.take().ok_or(LOST)?;
    let read = child.stdout.take().ok_or(LOST)?;
    send_line(&mut input, &start).await?;
    drop(start);
    let result = bridge(input, read, controls, stop, stream).await;
    if result.is_ok() && !child.wait().await.map_err(|_| LOST)?.success() {
        return Err(LOST.into());
    }
    result
}

#[tauri::command]
pub(crate) async fn attach_agent(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    operation: String,
    stream: Channel<Value>,
) -> std::result::Result<(), String> {
    let (chat, profile, lease) = queue::endpoint(&state, &operation)?;
    let (_registration, stop) = runtime.register_chat(&chat, &profile, &operation)?;
    let link = reconnect::connect(&lease).await.map_err(|_| LOST)?;
    let (read, write) = tokio::io::split(link);
    let (tx, controls) = mpsc::channel(8);
    runtime
        .workers
        .0
        .lock()
        .map_err(|_| BUSY)?
        .insert(operation.clone(), Proxy(tx));
    let _link = Link(&runtime.workers, operation);
    bridge(write, read, controls, stop, stream).await
}

async fn bridge(
    mut input: impl tokio::io::AsyncWrite + Unpin,
    read: impl tokio::io::AsyncRead + Unpin,
    mut controls: mpsc::Receiver<(Control, Response)>,
    mut stop: oneshot::Receiver<()>,
    stream: Channel<Value>,
) -> std::result::Result<(), String> {
    let mut lines = BufReader::new(read).lines();
    let mut calls: HashMap<u64, Response> = HashMap::new();
    let mut seq = (uuid::Uuid::new_v4().as_u128() as u64) >> 1;
    let mut stopping = false;
    loop {
        tokio::select! {
            _ = &mut stop, if !stopping => {
                stopping = true;
                send_line(&mut input, &(0u64, Control::Stop)).await?;
            }
            Some((control, reply)) = controls.recv() => {
                seq += 1;
                send_line(&mut input, &(seq, control)).await?;
                calls.insert(seq, reply);
            }
            line = lines.next_line() => {
                let line = line.map_err(|_| LOST)?.ok_or(LOST)?;
                let packet: Packet = serde_json::from_str(&line).map_err(|_| LOST)?;
                match packet {
                    Packet::Event(value) => { let _ = stream.send(value); }
                    Packet::Change(id, patch) => crate::changes::receive(id, patch),
                    Packet::Reply(seq, error) => {
                        if let Some(reply) = calls.remove(&seq) {
                            let _ = reply.send(error.map_or(Ok(()), |e| Err(reply_error(e))));
                        }
                    }
                    Packet::End(error) => {
                        return error.map_or(Ok(()), Err);
                    }
                }
            }
        }
    }
}

fn output(packet: &Packet) -> std::io::Result<()> {
    reconnect::record(packet);
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(&mut out, packet)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn events() -> Channel<Event> {
    Channel::new(move |body| {
        let InvokeResponseBody::Json(data) = body else {
            return Ok(());
        };
        let value: Value = serde_json::from_str(&data)?;
        if let Some(id) = value.pointer("/value/change/id").and_then(Value::as_str) {
            if let Some(patch) = crate::changes::preview_change(id.into()) {
                let _ = output(&Packet::Change(id.into(), patch));
            }
        }
        let _ = output(&Packet::Event(value));
        Ok(())
    })
}

impl From<Failure> for String {
    fn from(error: Failure) -> Self {
        error.0.into()
    }
}

fn receive(attached: Arc<AtomicBool>, lease: String) -> Result<mpsc::Receiver<(u64, Control)>> {
    let (sender, receiver) = mpsc::channel(8);
    reconnect::listen(lease, attached.clone(), sender.clone()).map_err(|_| LOST)?;
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str(&line) else {
                break;
            };
            if sender.blocking_send(message).is_err() {
                break;
            }
        }
        attached.store(false, Ordering::Release);
    });
    Ok(receiver)
}

// The same isolated worker as a local background request. Close the parent
// pipe after submission so only the desktop can attach and grant permissions.
pub(super) async fn submit_remote(
    store: &Store,
    request: Request,
    permit: super::telegram::Permit,
) -> Result<()> {
    request.prompt()?;
    store.cursor(&request)?;
    permit.check(store, &request)?;
    let start = Start {
        assistant: None,
        night: None,
        file: store.file.clone(),
        source: store.source.clone(),
        language: "ru".into(),
        notify: false,
        remote: Some(permit),
        request,
        review: None,
    };
    spawn_request(store, start).await
}

pub(super) async fn submit_continuation(
    store: &Store,
    request: Request,
    mode: super::night::Mode,
    language: String,
    notify: bool,
) -> Result<()> {
    spawn_request(
        store,
        Start {
            assistant: None,
            night: Some(mode),
            file: store.file.clone(),
            source: store.source.clone(),
            language,
            notify,
            remote: None,
            request,
            review: None,
        },
    )
    .await
}

async fn spawn_request(store: &Store, start: Start) -> Result<()> {
    let _profile = queue::profile_guard(store, &start.request.profile, false)?;
    let op = start.request.operation.clone();
    let mut cmd = Command::new(crate::companion::prepare(store)?);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .arg("--pult-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(false)
        .spawn()
        .map_err(|_| LOST)?;
    let mut input = child.stdin.take().ok_or(LOST)?;
    send_line(&mut input, &start).await?;
    drop(input);
    let waiter = tokio::spawn(async move {
        let _ = child.wait().await;
    });
    for _ in 0..50 {
        if queue::endpoint(store, &op).is_ok() {
            return Ok(());
        }
        if waiter.is_finished() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if store
        .open()?
        .prepare("SELECT 1 FROM operations WHERE id=?1")?
        .exists([op])?
    {
        return Ok(());
    }
    Err(LOST)
}

async fn serve(mut start: Start) -> Result<()> {
    crate::language::set_language(&start.language, "en");
    let db = Store {
        file: start.file,
        source: start.source,
    };
    let _activity = db.activity(false)?;
    let request = &mut start.request;
    let _chat = queue::chat_guard(&db, &request.chat)?;
    let _profile = queue::profile_guard(&db, &request.profile, false)?;
    request.prompt()?;
    if !request.context.is_empty() {
        let review = start.review.take().ok_or(STALE)?;
        if review.context != crate::providers::digest(&request.context)
            || review.project != request.project
            || review.chat != request.chat
            || review.profile != request.profile
            || review.identity != request.identity
            || review.version != request.version
            || review.fresh != request.fresh
        {
            return Err(STALE);
        }
        request.review = Some(review);
    }
    if let Some(permit) = &start.remote {
        permit.check(&db, request)?
    }
    if let Some(mode @ (super::night::Mode::Resume { .. } | super::night::Mode::Transfer { .. })) =
        &start.night
    {
        super::night::validate(&db, request, mode, false)?;
    }
    let mut ticket = queue::Ticket::join(&db, request)?;
    let attached = Arc::new(AtomicBool::new(true));
    let (_, _, lease) = queue::endpoint(&db, &request.operation)?;
    let mut control = receive(attached, lease)?;
    reconnect::record(&Packet::Event(
        json!({"kind":"identity","value":request.identity}),
    ));
    let stream = events();
    let runtime = Arc::new(Runtime::default());
    if let Some(ticket) = start.assistant.take() {
        runtime.assistants.attach(ticket)?;
    }
    let operation = request.operation.clone();
    let mut timer = tokio::time::interval(Duration::from_millis(350));
    let mut listening = true;
    loop {
        tokio::select! {
            message = control.recv(), if listening => match message {
                Some((_, Control::Stop)) => return Err(STOP),
                Some((seq, _)) => { let _ = output(&Packet::Reply(seq, Some(STALE.into()))); }
                None => listening = false,
            },
            _ = timer.tick() => if ticket.admit(&db)? { break },
        }
    }
    let _ = output(&Packet::Event(json!({"kind":"running"})));
    let mut config = db.login_config(&request.project, &request.profile)?;
    config.diagnostics = Some(stream.clone());
    let mut status = {
        let inspect = async {
            config.check_proxy().await;
            super::inspect(&config).await
        };
        tokio::pin!(inspect);
        loop {
            tokio::select! {
                result = &mut inspect => break result?,
                _ = timer.tick() => if ticket.cancelled()? { return Err(STOP); },
                message = control.recv(), if listening => match message {
                    Some((_, Control::Stop)) => return Err(STOP),
                    Some((seq, _)) => { let _ = output(&Packet::Reply(seq, Some(STALE.into()))); }
                    None => listening = false,
                }
            }
        }
    };
    db.bind_status(&request.profile, &mut status)?;
    if let Some(mode @ super::night::Mode::Transfer { .. }) = &start.night {
        if !ticket.cancelled()?
            && status.identity == request.identity
            && status.version == request.version
            && status.windows.iter().any(|w| w.left == 0.0)
        {
            super::night::pool::skip_empty(&db, request, mode, start.notify)?;
            // This worker did not run a turn. Only the eventual recipient may signal success.
            return Err(STOP);
        }
    }
    status.authorize(&request.identity)?;
    runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .insert(request.profile.clone(), status);
    if ticket.cancelled()? {
        return Err(STOP);
    }
    if let Some(permit) = &start.remote {
        permit.check(&db, &start.request)?
    }
    let current = db.submitted_cursor(&db.open()?, &start.request)?;
    let session = match &start.night {
        Some(super::night::Mode::Resume { thread, .. }) if current.is_none() => {
            Some(thread.clone())
        }
        Some(super::night::Mode::Resume { .. }) => return Err(STALE),
        _ => current,
    };
    let turn = super::run_project(
        &db,
        &runtime,
        start.request,
        session,
        stream,
        Some((config, start.night.map(|mode| (mode, start.notify)))),
        None,
    );
    tokio::pin!(turn);
    let mut replies = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            biased;
            result = &mut turn => {
                // A follow-up already accepted by Codex may still be sending
                // its acknowledgement to the window. Order that before End.
                let _ = tokio::time::timeout(Duration::from_secs(2), async {
                    while replies.join_next().await.is_some() {}
                }).await;
                return result;
            }
            Some(_) = replies.join_next(), if !replies.is_empty() => {},
            _ = timer.tick() => {
                if ticket.cancelled().unwrap_or(true) { runtime.cancel(&operation)?; }
            }
            message = control.recv(), if listening => {
                let Some((seq, action)) = message else {
                    listening = false;
                    runtime.prompts.disconnect(&operation);
                    continue;
                };
                if matches!(action, Control::Stop) { runtime.cancel(&operation)?; continue; }
                let db = db.clone();
                let runtime = Arc::clone(&runtime);
                let op = operation.clone();
                replies.spawn(async move {
                    let result = match action {
                        Control::Steer(message) => steer::deliver(&db, &runtime, message).await,
                        Control::Permission { id, decision } => {
                            crate::permissions::resolve_permission(&db, &runtime, op, id, decision).await
                        }
                        Control::Stop => unreachable!(),
                    };
                    let _ = output(&Packet::Reply(seq, result.err().map(String::from)));
                });
            }
        }
    }
}

pub(crate) fn main() {
    // A worker gets exactly one reviewed request from its parent. End-of-file
    // afterwards only means the window is gone, never "cancel" or "resubmit".
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return;
    }
    let Ok(start) = serde_json::from_str::<Start>(&line) else {
        return;
    };
    drop(line);
    let notify = start.notify;
    let database = start.file.clone();
    let remote = start.remote.as_ref().map(|_| {
        (
            Store {
                file: database.clone(),
                source: start.source.clone(),
            },
            start.request.operation.clone(),
            start.request.project.clone(),
        )
    });
    let continuation = matches!(
        start.night,
        Some(super::night::Mode::Resume { .. } | super::night::Mode::Transfer { .. })
    )
    .then(|| {
        (
            Store {
                file: database.clone(),
                source: start.source.clone(),
            },
            start.request.operation.clone(),
        )
    });
    let result = tauri::async_runtime::block_on(serve(start));
    if let Some((store, op)) = continuation {
        let _ = super::night::pause(&store, &op);
    }
    if result.is_err() {
        if let Some((store, op, project)) = remote {
            super::telegram::early_failure(&store, &project, &op);
        }
    }
    super::sound::background(&database, result.is_ok());
    if notify && !matches!(&result, Err(error) if error.0 == STOP.0) {
        super::notice::finished(result.is_ok());
    }
    let _ = output(&Packet::End(result.err().map(String::from)));
}
