//! Per-CLI HTTP CONNECT endpoint for SOCKS profiles. TLS stays end to end.
//! Only the ephemeral loopback login goes to Codex. The upstream connector
//! opens TCP directly to the configured proxy, independent of OS proxy settings.
use crate::domain::{Failure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use http::Uri;
use hyper_util::client::legacy::connect::{proxy::SocksV5, HttpConnector};
use percent_encoding::percent_decode_str;
use reqwest::Url;
use std::{
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use tower_service::Service;

const START: Failure = Failure("Не удалось запустить локальный туннель SOCKS5 для Codex.");
const UNUSED: Failure =
    Failure("Codex не использовал туннель SOCKS5 профиля. Проверьте версию CLI.");
const FAILED: Failure = Failure("Не удалось подключиться к Codex через SOCKS5. Проверьте авторизацию и доступ к chatgpt.com:443.");
const ATTEMPTED: u8 = 1;
const CONNECTED: u8 = 2;

pub(super) struct Bridge {
    pub(super) endpoint: String,
    api: Arc<AtomicU8>,
    task: JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        // Dropping the listener task also aborts its JoinSet of open tunnels.
        self.task.abort();
    }
}

impl Bridge {
    pub(super) async fn start(route: &Url) -> Result<Self> {
        let proxy = Uri::builder()
            .scheme("http")
            .authority(format!(
                "{}:{}",
                route.host_str().ok_or(START)?,
                route.port().ok_or(START)?
            ))
            .path_and_query("/")
            .build()
            .map_err(|_| START)?;
        let mut connector = SocksV5::new(proxy, HttpConnector::new()).local_dns(false);
        if !route.username().is_empty() {
            let decode = |s: &str| {
                percent_decode_str(s)
                    .decode_utf8()
                    .map(|s| s.into_owned())
                    .map_err(|_| START)
            };
            connector = connector.with_auth(
                decode(route.username())?,
                decode(route.password().unwrap_or_default())?,
            );
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|_| START)?;
        let addr = listener.local_addr().map_err(|_| START)?;
        let login = format!("pult:{}", uuid::Uuid::new_v4().simple());
        let endpoint = format!("http://{login}@{addr}");
        let api = Arc::new(AtomicU8::new(0));
        let backend = Arc::new(Backend {
            connector,
            auth: format!("Basic {}", STANDARD.encode(login)),
            api: api.clone(),
        });
        let task = tokio::spawn(async move {
            let mut active = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept(), if active.len() < 32 => {
                        let Ok((stream, _)) = accepted else { break };
                        active.spawn(backend.clone().serve(stream));
                    }
                    _ = active.join_next(), if !active.is_empty() => {}
                }
            }
        });
        Ok(Self {
            endpoint,
            api,
            task,
        })
    }

    // Only API connections count. An unrelated telemetry or login request
    // must not make an unverified profile eligible for sending a prompt.
    pub(super) fn check_api(&self) -> Result<()> {
        match self.api.load(Ordering::Relaxed) {
            CONNECTED => Ok(()),
            ATTEMPTED => Err(FAILED),
            _ => Err(UNUSED),
        }
    }
}

struct Backend {
    connector: SocksV5<HttpConnector>,
    auth: String,
    api: Arc<AtomicU8>,
}

impl Backend {
    async fn serve(self: Arc<Self>, mut client: TcpStream) {
        let Ok(Some(dst)) = timeout(Duration::from_secs(5), self.destination(&mut client)).await
        else {
            let _ = client
                .write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                .await;
            return;
        };
        let api = matches!(
            dst.host(),
            Some("chatgpt.com" | "chat.openai.com" | "api.openai.com")
        );
        if api {
            self.api.fetch_max(ATTEMPTED, Ordering::Relaxed);
        }
        let connect = self.connector.clone().call(dst);
        let Ok(Ok(stream)) = timeout(Duration::from_secs(15), connect).await else {
            let _ = client
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
                .await;
            return;
        };
        if api {
            self.api.store(CONNECTED, Ordering::Relaxed);
        }
        if client
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await
            .is_ok()
        {
            let _ = copy_bidirectional(&mut client, &mut stream.into_inner()).await;
        }
    }

    async fn destination(&self, client: &mut TcpStream) -> Option<Uri> {
        let mut buf = [0; 8192];
        let mut len = 0;
        loop {
            let n = client.read(&mut buf[len..]).await.ok()?;
            if n == 0 {
                return None;
            }
            len += n;
            if buf[..len].ends_with(b"\r\n\r\n") {
                break;
            }
        }
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut req = httparse::Request::new(&mut headers);
        let parsed = req.parse(&buf[..len]).ok()?;
        if parsed != httparse::Status::Complete(len)
            || req.method != Some("CONNECT")
            || !req.headers.iter().any(|h| {
                h.name.eq_ignore_ascii_case("proxy-authorization")
                    && h.value == self.auth.as_bytes()
            })
        {
            return None;
        }
        let host = req.path?.strip_suffix(":443")?.to_ascii_lowercase();
        if !(host == "chatgpt.com"
            || host.ends_with(".chatgpt.com")
            || host.ends_with(".openai.com"))
            || !host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
            || host.len() > 253
        {
            return None;
        }
        format!("https://{host}:443/").parse().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pair(auth: &str) -> (TcpListener, Bridge) {
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route = Url::parse(&format!("socks5://{auth}{}", proxy.local_addr().unwrap())).unwrap();
        (proxy, Bridge::start(&route).await.unwrap())
    }

    async fn connect(bridge: &Bridge, login: &Bridge, target: &str) -> TcpStream {
        let url = Url::parse(&bridge.endpoint).unwrap();
        let auth = Url::parse(&login.endpoint).unwrap();
        let header = STANDARD.encode(format!("{}:{}", auth.username(), auth.password().unwrap()));
        let mut stream = TcpStream::connect(("127.0.0.1", url.port().unwrap()))
            .await
            .unwrap();
        let request =
            format!("CONNECT {target} HTTP/1.1\r\nProxy-Authorization: Basic {header}\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        stream
    }

    async fn response(stream: &mut TcpStream, status: &str) {
        let mut data = vec![];
        while !data.ends_with(b"\r\n\r\n") {
            data.push(stream.read_u8().await.unwrap());
        }
        assert!(String::from_utf8(data).unwrap().starts_with(status));
    }

    async fn field(stream: &mut TcpStream) -> Vec<u8> {
        let mut field = vec![0; stream.read_u8().await.unwrap() as usize];
        stream.read_exact(&mut field).await.unwrap();
        field
    }

    async fn handshake(listener: &TcpListener, auth: bool) -> TcpStream {
        let (mut stream, _) = listener.accept().await.unwrap();
        assert_eq!(stream.read_u8().await.unwrap(), 5);
        let method = if auth { 2 } else { 0 };
        assert!(field(&mut stream).await.contains(&method));
        stream.write_all(&[5, method]).await.unwrap();
        if auth {
            assert_eq!(stream.read_u8().await.unwrap(), 1);
            assert_eq!(field(&mut stream).await, b"a@b");
            assert_eq!(field(&mut stream).await, b"p%20:ss");
            stream.write_all(&[1, 0]).await.unwrap();
        }
        let mut header = [0; 4];
        stream.read_exact(&mut header).await.unwrap();
        assert_eq!(header, [5, 1, 0, 3]);
        assert_eq!(field(&mut stream).await, b"chatgpt.com");
        assert_eq!(stream.read_u16().await.unwrap(), 443);
        stream
            .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 80])
            .await
            .unwrap();
        stream
    }

    #[tokio::test]
    async fn https_proxy_request_uses_profile_auth_and_socks_dns() {
        let (listener, bridge) = pair("a%40b:p%2520%3Ass@").await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .proxy(reqwest::Proxy::all(&bridge.endpoint).unwrap())
            .build()
            .unwrap();
        let mock = async {
            let mut upstream = handshake(&listener, true).await;
            // Codex owns TLS. Only the ClientHello should reach the test server.
            assert_eq!(upstream.read_u8().await.unwrap(), 22);
        };
        let request = client.get("https://chatgpt.com/").send();
        timeout(Duration::from_secs(5), async {
            let (response, ()) = tokio::join!(request, mock);
            assert!(response.is_err()); // mock closes without a TLS reply
        })
        .await
        .unwrap();
        assert!(bridge.check_api().is_ok());
    }

    #[tokio::test]
    async fn tunnel_is_bidirectional_and_drops_with_its_process() {
        timeout(Duration::from_secs(5), async {
            let (listener, bridge) = pair("").await;
            let mut client = connect(&bridge, &bridge, "chatgpt.com:443").await;
            let mut upstream = handshake(&listener, false).await;
            response(&mut client, "HTTP/1.1 200").await;
            client.write_all(b"X").await.unwrap();
            assert_eq!(upstream.read_u8().await.unwrap(), b'X');
            upstream.write_all(b"Y").await.unwrap();
            assert_eq!(client.read_u8().await.unwrap(), b'Y');
            drop(bridge);
            assert!(client.read_u8().await.is_err());
            assert!(upstream.read_u8().await.is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn rejects_other_profiles_and_non_codex_destinations() {
        timeout(Duration::from_secs(5), async {
            let (listener, bridge) = pair("").await;
            let (_, other) = pair("").await;
            for (login, target) in [
                (&other, "chatgpt.com:443"),
                (&bridge, "127.0.0.1:10808"),
                (&bridge, "chatgpt.com:80"),
                (&bridge, "chatgpt.com.example:443"),
                (&bridge, "localhost@api.openai.com:443"),
                (&bridge, "[::1]:443"),
            ] {
                let mut client = connect(&bridge, login, target).await;
                response(&mut client, "HTTP/1.1 403").await;
            }
            assert!(timeout(Duration::from_millis(100), listener.accept())
                .await
                .is_err());
            assert_eq!(bridge.check_api().unwrap_err().0, UNUSED.0);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn rejected_socks_handshake_fails_without_fallback() {
        timeout(Duration::from_secs(5), async {
            let (listener, bridge) = pair("").await;
            let mut client = connect(&bridge, &bridge, "chatgpt.com:443").await;
            let (mut proxy, _) = listener.accept().await.unwrap();
            let mut hello = [0; 3];
            proxy.read_exact(&mut hello).await.unwrap();
            proxy.write_all(&[5, 255]).await.unwrap();
            response(&mut client, "HTTP/1.1 502").await;
            assert_eq!(bridge.check_api().unwrap_err().0, FAILED.0);
        })
        .await
        .unwrap();
    }
}
