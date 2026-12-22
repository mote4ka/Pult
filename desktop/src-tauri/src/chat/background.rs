//! An opt-in, one-turn background process. Only inherited pipes can submit
//! work or grant permissions. No listener, login item or on-disk input queue.
use super::{queue, steer, Approvals, Request, Runtime, Store, BUSY, STALE, STOP};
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
    file: PathBuf,
    source: PathBuf,
    language: String,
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
enum Packet {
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

async fn send_line(input: &mut tokio::process::ChildStdin, value: &impl Serialize) -> Result<()> {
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

#[tauri::command]
pub(crate) async fn start_agent(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Request,
    approvals: State<'_, Approvals>,
    stream: Channel<Value>,
) -> std::result::Result<(), String> {
    let mut request = request;
    let _activity = state.activity(false)?;
    request.authorize_context(&approvals)?;
    request.prompt()?;
    state.cursor(&request)?;
    let op = request.operation.clone();
    let (_registration, mut stop) = runtime.register_chat(&request.chat, &request.profile, &op)?;
    let (tx, mut controls) = mpsc::channel(8);
    runtime
        .workers
        .0
        .lock()
        .map_err(|_| BUSY)?
        .insert(op.clone(), Proxy(tx));
    let _link = Link(&runtime.workers, op);
    let start = Start {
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
    let mut lines = BufReader::new(child.stdout.take().ok_or(LOST)?).lines();
    send_line(&mut input, &start).await?;
    drop(start);
    let mut calls: HashMap<u64, Response> = HashMap::new();
    let mut seq = 0u64;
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
                        drop(input);
                        let status = child.wait().await.map_err(|_| LOST)?;
                        if !status.success() { return Err(LOST.0.into()); }
                        return error.map_or(Ok(()), Err);
                    }
                }
            }
        }
    }
}

fn output(packet: &Packet) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(&mut out, packet)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn events(attached: Arc<AtomicBool>) -> Channel<Event> {
    Channel::new(move |body| {
        let InvokeResponseBody::Json(data) = body else {
            return Ok(());
        };
        let value: Value = serde_json::from_str(&data)?;
        let prompt = value["kind"] == "permission" && !value["value"].is_null();
        if attached.load(Ordering::Acquire) {
            if let Some(id) = value.pointer("/value/change/id").and_then(Value::as_str) {
                if let Some(patch) = crate::changes::preview_change(id.into()) {
                    let _ = output(&Packet::Change(id.into(), patch));
                }
            }
            if output(&Packet::Event(value)).is_err() {
                attached.store(false, Ordering::Release);
            }
        }
        // Never auto-approve a prompt when there is no UI to answer it.
        if prompt && !attached.load(Ordering::Acquire) {
            return Err(std::io::Error::from(std::io::ErrorKind::BrokenPipe).into());
        }
        Ok(())
    })
}

impl From<Failure> for String {
    fn from(error: Failure) -> Self {
        error.0.into()
    }
}

fn receive(attached: Arc<AtomicBool>) -> mpsc::Receiver<(u64, Control)> {
    let (sender, receiver) = mpsc::channel(8);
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
    receiver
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
    let mut ticket = queue::Ticket::join(&db, request)?;
    let attached = Arc::new(AtomicBool::new(true));
    let mut control = receive(attached.clone());
    let stream = events(attached);
    let runtime = Arc::new(Runtime::default());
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
    let config = db.login_config(&request.project, &request.profile)?;
    let mut status = {
        let inspect = super::inspect(&config);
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
    status.authorize(&request.identity)?;
    runtime
        .cache
        .lock()
        .map_err(|_| STALE)?
        .insert(request.profile.clone(), status);
    if ticket.cancelled()? {
        return Err(STOP);
    }
    let turn = super::run_project(&db, &runtime, start.request, stream);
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
    let result = tauri::async_runtime::block_on(serve(start));
    let _ = output(&Packet::End(result.err().map(String::from)));
}
