use super::{
    api::{Api, Problem},
    *,
};
use std::{
    fs::File,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
};
use tokio::time::sleep;

#[derive(Serialize, Deserialize)]
struct Boot {
    file: PathBuf,
    source: PathBuf,
    run: String,
    // Unix only. This field is delivered through an anonymous pipe, never saved.
    token: Option<String>,
}
#[cfg(windows)]
fn protected(secret: Vec<u8>, encrypt: bool) -> Result<Vec<u8>> {
    crate::proxy::protect_local(b"Pult Telegram bot v1".to_vec(), secret, encrypt)
        .map_err(|_| INVALID)
}
fn launch(store: &Store, run: String, token: Option<String>) -> Result<()> {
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
        .arg("--pult-telegram")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| INVALID)?;
    let mut pipe = child.stdin.take().ok_or(INVALID)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    serde_json::to_writer(
        &mut pipe,
        &Boot {
            file: store.file.clone(),
            source: store.source.clone(),
            run,
            token,
        },
    )
    .map_err(|_| INVALID)?;
    pipe.flush().map_err(|_| INVALID)
}

pub(super) fn connect(store: &Store, token: String, bot: String) -> Result<()> {
    #[cfg(windows)]
    let (sealed, session) = (Some(protected(token.into_bytes(), true)?), None);
    #[cfg(not(windows))]
    let (sealed, session) = (None::<Vec<u8>>, Some(token));
    let run = update(store, |c, db| {
        clear(db)?;
        *c = Config {
            active: true,
            bot,
            scope: id(),
            notices: NOTICES.iter().map(|(n, _)| n.to_string()).collect(),
            ..Config::default()
        };
        c.rotate();
        c.pair();
        db.execute("INSERT INTO bridge(id,body,sealed) VALUES(1,'{}',?1) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed",[sealed])?;
        Ok(c.run.clone())
    })?;
    launch(store, run, session)
}
pub(super) fn restart(store: &Store) -> Result<()> {
    if !cfg!(windows) {
        return Err(INVALID);
    }
    let run = update(store, |c, db| {
        if c.bot.is_empty()
            || !db
                .prepare("SELECT 1 FROM bridge WHERE sealed IS NOT NULL")?
                .exists([])?
        {
            return Err(INVALID);
        }
        c.active = true;
        c.rotate();
        if c.owner.is_none() {
            c.pair()
        }
        Ok(c.run.clone())
    })?;
    launch(store, run, None)
}

pub(crate) fn startup(store: Store) {
    if cfg!(windows) && exists(&store) {
        std::thread::spawn(move || {
            if let Ok(c) = read(&store) {
                if c.active && (!c.running() || c.version != VERSION) {
                    let _ = restart(&store);
                }
            }
        });
    }
}
fn run_lock(store: &Store, run: &str) -> Result<File> {
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(store.file.with_extension("telegram.lock"))
        .map_err(|_| INVALID)?;
    for _ in 0..80 {
        let c = read(store)?;
        if !c.active || c.run != run {
            return Err(INVALID);
        }
        if file.try_lock().is_ok() {
            return Ok(file);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err(INVALID)
}
pub(crate) fn main() {
    let Ok(boot) = serde_json::from_reader::<_, Boot>(std::io::stdin().lock().take(65536)) else {
        return;
    };
    let store = Store {
        file: boot.file,
        source: boot.source,
    };
    let Ok(_lock) = run_lock(&store, &boot.run) else {
        return;
    };
    #[cfg(windows)]
    let token = open(&store)
        .and_then(|db| {
            Ok(
                db.query_row("SELECT sealed FROM bridge WHERE id=1", [], |r| {
                    r.get::<_, Vec<u8>>(0)
                })?,
            )
        })
        .and_then(|v| protected(v, false))
        .ok()
        .and_then(|s| String::from_utf8(s).ok());
    #[cfg(not(windows))]
    let token = boot.token;
    let Some(token) = token else { return };
    let Ok(api) = Api::new(token) else { return };
    tauri::async_runtime::block_on(async {
        loop {
            serve(&store, &boot.run, &api).await;
            // A transient SQLite lock must not permanently stop a detached bridge.
            if !read(&store).is_ok_and(|c| c.active && c.run == boot.run) {
                break;
            }
            sleep(Duration::from_secs(5)).await;
        }
    });
}
fn beat(store: &Store, run: &str, status: Option<&str>) -> Result<()> {
    update(store, |c, _| {
        if !c.active || c.run != run {
            return Err(INVALID);
        }
        c.heartbeat = now();
        if let Some(label) = status {
            c.health = label.into()
        }
        Ok(())
    })
}
pub(super) async fn serve(store: &Store, run: &str, api: &Api) {
    if beat(store, run, Some("connecting")).is_err() {
        return;
    }
    let mut clock = tokio::time::interval(Duration::from_secs(2));
    let poll = polling(store, run, api);
    let alerts = events::delivery(store, run, api);
    let quotas = limits::monitor(store, run);
    tokio::pin!(poll, alerts, quotas);
    loop {
        tokio::select! {
            _=clock.tick()=>{
                let Ok(current)=read(store) else {continue};
                if !current.active || current.run!=run {break}
                if now()-current.heartbeat>=12 {let _=beat(store,run,None);}
            },
            _=&mut poll=>break,
            _=&mut alerts=>break,
            _=&mut quotas=>break,
        }
    }
}

// Only paginate existing lists in place. Never overwrite an alert, answer or
// permission prompt just because it has a shortcut to a different view.
fn page_callback(command: &str) -> bool {
    command.split_once('_').is_some_and(|(name, arg)| {
        matches!(
            name,
            "/limits" | "/projects" | "/chats" | "/tasks" | "/model" | "/account"
        ) && !arg.is_empty()
            && arg.len() < 12
            && arg.bytes().all(|b| b.is_ascii_digit())
    })
}

async fn polling(store: &Store, run: &str, api: &Api) -> Result<()> {
    let mut retry = 2;
    loop {
        let cfg = read(store)?;
        if !cfg.active || cfg.run != run {
            return Ok(());
        }
        match api.poll(cfg.offset).await {
            Ok(updates) => {
                retry = 2;
                beat(store, run, Some("online"))?;
                for msg in updates {
                    let before = read(store)?;
                    let claimed = api::claim(store, run, &msg)?;
                    if let Some(id) = msg["callback_query"]["id"].as_str() {
                        let owner = msg["callback_query"]["from"]["id"].as_i64();
                        let expired =
                            (claimed.is_none() && owner.is_some() && owner == before.owner)
                                .then_some(before.language);
                        api.acknowledge(id, expired).await;
                    }
                    let Some((c, text)) = claimed else {
                        if before.candidate.is_none() && before.owner.is_none() {
                            let after = read(store)?;
                            if let Some(candidate) =
                                after.candidate.filter(|_| after.active && after.run == run)
                            {
                                let hint = after.language.t(
                                    "Сверьте ID и подтвердите привязку в Pult на компьютере.",
                                    "Check your ID and confirm pairing in Pult on your computer.",
                                    "请核对 ID，然后在电脑上的 Pult 中确认配对。",
                                );
                                let _ = api
                                    .send(
                                        candidate,
                                        &after,
                                        format!("Telegram ID · {candidate}\n{hint}").into(),
                                    )
                                    .await;
                            }
                        }
                        continue;
                    };
                    let reply = commands::dispatch(store, &c, &text)
                        .await
                        .unwrap_or_else(|_| c.language.unavailable().into());
                    let current = read(store)?;
                    if current.matches(&c) {
                        let owner = c.owner.ok_or(INVALID)?;
                        let origin = &msg["callback_query"]["message"];
                        let protected = origin["has_protected_content"].as_bool().unwrap_or(false);
                        let result = match origin["message_id"].as_i64() {
                            Some(id) if text.starts_with("/alert_") && !reply.rows.is_empty() => {
                                api.update_menu(owner, &current, id, &reply).await
                            }
                            Some(id)
                                if page_callback(&text)
                                    && protected == current.protect
                                    && !reply.rows.is_empty() =>
                            {
                                api.update_page(owner, &current, id, reply).await
                            }
                            _ => api.send(owner, &current, reply).await,
                        };
                        if let Err(p) = result {
                            beat(store, run, Some(p.label()))?;
                            if let Problem::Slow(seconds) = p {
                                sleep(Duration::from_secs(seconds)).await
                            }
                        }
                    }
                }
            }
            Err(p) => {
                beat(store, run, Some(p.label()))?;
                let seconds = match p {
                    Problem::Slow(secs) => secs,
                    Problem::InvalidToken | Problem::Conflict => 60,
                    _ => retry,
                };
                sleep(Duration::from_secs(seconds)).await;
                retry = (retry * 2).min(60);
            }
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn synthetic_token_stays_protected_at_rest() {
    let text = b"offline-test-value".to_vec();
    let sealed = protected(text.clone(), true).unwrap();
    assert!(!sealed.windows(text.len()).any(|s| s == text));
    assert_eq!(protected(sealed, false).unwrap(), text);
}
