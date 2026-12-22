//! One authenticated, machine-local link per running turn. The queue contains
//! only a private lease name. Replay buffers and request bodies stay in memory.
use super::background::{Control, Packet};
use crate::providers::digest;
use std::{
    collections::VecDeque,
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::{broadcast, mpsc},
};

type Frame = Arc<Vec<u8>>;

#[derive(Default)]
struct Log {
    opening: VecDeque<Frame>,
    packets: VecDeque<Frame>,
    size: usize,
}
struct Hub {
    log: Mutex<Log>,
    tx: broadcast::Sender<Frame>,
}
static HUB: OnceLock<Hub> = OnceLock::new();
const LIMIT: usize = 8 * 1024 * 1024;

impl Hub {
    fn emit(&self, packet: &Packet) {
        let Ok(mut line) = serde_json::to_vec(packet) else {
            return;
        };
        line.push(b'\n');
        let data = Arc::new(line);
        let Ok(mut log) = self.log.lock() else { return };
        if matches!(packet, Packet::Event(v) if matches!(v["kind"].as_str(),Some("identity"|"running"|"accepted")))
            && log.opening.len() < 3
        {
            log.opening.push_back(data.clone());
        } else if matches!(packet, Packet::Event(_) | Packet::Change(..)) {
            log.size += data.len();
            log.packets.push_back(data.clone());
            while log.size > LIMIT || log.packets.len() > 32000 {
                if let Some(old) = log.packets.pop_front() {
                    log.size -= old.len()
                }
            }
        }
        let _ = self.tx.send(data);
    }
    fn subscribe(&self) -> (VecDeque<Frame>, broadcast::Receiver<Frame>) {
        let log = self.log.lock().expect("event log");
        let mut replay = log.opening.clone();
        replay.extend(log.packets.iter().cloned());
        (replay, self.tx.subscribe())
    }
}
pub(super) fn record(packet: &Packet) {
    if let Some(h) = HUB.get() {
        h.emit(packet);
    }
}

#[cfg(windows)]
fn address(lease: &str) -> String {
    format!(r"\\.\pipe\pult-{}", digest(lease))
}
#[cfg(unix)]
fn address(lease: &str) -> std::path::PathBuf {
    std::path::PathBuf::from("/tmp").join(format!("pult-{}", &digest(lease)[..32]))
}
#[cfg(unix)]
struct SocketDir(std::path::PathBuf);
#[cfg(unix)]
impl Drop for SocketDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.0.join("events"));
        let _ = std::fs::remove_dir(&self.0);
    }
}

async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    lease: &str,
    server: bool,
) -> io::Result<()> {
    use tokio::io::AsyncReadExt;
    let host = digest(&format!("host/{lease}"));
    let client = digest(&format!("window/{lease}"));
    let (own, other) = if server {
        (host, client)
    } else {
        (client, host)
    };
    let mut buffer = [0; 64];
    if server {
        stream.write_all(own.as_bytes()).await?;
    }
    stream.read_exact(&mut buffer).await?;
    if buffer != other.as_bytes() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if !server {
        stream.write_all(own.as_bytes()).await?;
    }
    Ok(())
}

pub(super) async fn connect(
    lease: &str,
) -> io::Result<impl AsyncRead + AsyncWrite + Unpin + Send + 'static> {
    #[cfg(windows)]
    let mut stream = tokio::net::windows::named_pipe::ClientOptions::new().open(address(lease))?;
    #[cfg(unix)]
    let mut stream = tokio::net::UnixStream::connect(address(lease).join("events")).await?;
    tokio::time::timeout(Duration::from_secs(2), handshake(&mut stream, lease, false)).await??;
    Ok(stream)
}

async fn forward<S: AsyncRead + AsyncWrite + Unpin>(
    mut conn: S,
    lease: &str,
    tx: &mpsc::Sender<(u64, Control)>,
) -> io::Result<()> {
    tokio::time::timeout(Duration::from_secs(2), handshake(&mut conn, lease, true)).await??;
    let (read, mut write) = tokio::io::split(conn);
    let mut lines = BufReader::new(read).lines();
    let (replay, mut events) = HUB.get().unwrap().subscribe();
    for data in replay {
        write.write_all(&data).await?;
    }
    loop {
        tokio::select! {
            event=events.recv()=> {
                let Ok(data)=event else {break};
                write.write_all(&data).await?;
            }
            next=lines.next_line()=> {
                let Some(line)=next? else {break};
                let item=serde_json::from_str(&line)?;
                if tx.send(item).await.is_err() {break}
            }
        }
    }
    Ok(())
}

pub(super) fn listen(
    lease: String,
    attached: Arc<AtomicBool>,
    tx: mpsc::Sender<(u64, Control)>,
) -> io::Result<()> {
    let path = address(&lease);
    #[cfg(windows)]
    let mut server = tokio::net::windows::named_pipe::ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&path)?;
    #[cfg(unix)]
    let (listener, dir) = {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        let dir = SocketDir(path.clone());
        (tokio::net::UnixListener::bind(path.join("events"))?, dir)
    };
    let _ = HUB.set(Hub {
        log: Mutex::default(),
        tx: broadcast::channel(1024).0,
    });
    tokio::spawn(async move {
        #[cfg(unix)]
        let _dir = dir;
        while attached.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(100)).await
        }
        loop {
            #[cfg(windows)]
            {
                if server.connect().await.is_err() {
                    break;
                }
                let _ = forward(&mut server, &lease, &tx).await;
                if server.disconnect().is_err() {
                    break;
                }
            }
            #[cfg(unix)]
            {
                let Ok((conn, _)) = listener.accept().await else {
                    break;
                };
                let _ = forward(conn, &lease, &tx).await;
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replay_excludes_control_replies_and_keeps_live_order() {
        let hub = Hub {
            log: Mutex::default(),
            tx: broadcast::channel(4).0,
        };
        hub.emit(&Packet::Event(serde_json::json!({"kind":"accepted"})));
        hub.emit(&Packet::Reply(3, None));
        let (log, mut events) = hub.subscribe();
        assert_eq!(log.len(), 1);
        hub.emit(&Packet::Event(
            serde_json::json!({"kind":"tokens","value":33}),
        ));
        assert!(String::from_utf8_lossy(&events.try_recv().unwrap()).contains("tokens"));
    }
    #[tokio::test]
    async fn private_turn_link_validates_both_parties() {
        let (mut a, mut b) = tokio::io::duplex(128);
        let (l, r) = tokio::join!(
            handshake(&mut a, "lease", true),
            handshake(&mut b, "lease", false)
        );
        assert!(l.is_ok() && r.is_ok());
        let (mut a, mut b) = tokio::io::duplex(128);
        let (l, r) = tokio::join!(handshake(&mut a, "lease", true), async move {
            handshake(&mut b, "other", false).await
        });
        assert!(l.is_err() && r.is_err());
    }
}
