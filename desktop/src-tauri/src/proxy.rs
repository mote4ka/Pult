//! Routes are device-local. Only the Codex child process and a user-initiated
//! connectivity check receive a proxy URL containing credentials.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use reqwest::{Client, Proxy, Url};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    net::IpAddr,
    time::{Duration, Instant},
};

const INVALID: Failure = Failure("Проверьте протокол, адрес и порт прокси.");
const LOCKED: Failure = Failure("Не удалось открыть данные прокси. Введите логин и пароль заново.");
const FAILED: Failure = Failure(
    "Не удалось проверить прокси. Проверьте адрес, авторизацию или выберите другой сервис.",
);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    endpoint: String,
    enabled: bool,
    has_login: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    endpoint: String,
    enabled: bool,
    auth: Auth,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Auth {
    None,
    Keep,
    Replace { username: String, password: String },
}

pub fn list(db: &Connection) -> Result<BTreeMap<String, Info>> {
    let mut query =
        db.prepare("SELECT profile,endpoint,enabled,protected IS NOT NULL FROM profile_proxies")?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get(0)?,
            Info {
                endpoint: row.get(1)?,
                enabled: row.get(2)?,
                has_login: row.get(3)?,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn parse(endpoint: &str) -> Result<Url> {
    if endpoint.len() > 1024
        || endpoint
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
        || endpoint.contains(['@', '?', '#', '\\', '%'])
    {
        return Err(INVALID);
    }
    let (_, address) = endpoint.split_once("://").ok_or(INVALID)?;
    if address.contains('/')
        || !address
            .rsplit_once(':')
            .is_some_and(|(_, port)| port.parse::<u16>().is_ok_and(|n| n > 0))
    {
        return Err(INVALID);
    }
    let url = Url::parse(endpoint).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
        || url.host_str().is_none_or(str::is_empty)
        || url.port_or_known_default().is_none()
    {
        return Err(INVALID);
    }
    Ok(url)
}

#[cfg(windows)]
fn protect(profile: &str, endpoint: &str, data: Vec<u8>, encrypt: bool) -> Result<Vec<u8>> {
    protect_local(
        format!("Pult proxy\0{profile}\0{endpoint}").into_bytes(),
        data,
        encrypt,
    )
}

#[cfg(windows)]
pub(crate) fn protect_local(
    mut binding: Vec<u8>,
    mut data: Vec<u8>,
    encrypt: bool,
) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    fn blob(bytes: &mut [u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: bytes.len() as u32,
            pbData: bytes.as_mut_ptr(),
        }
    }
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: input and entropy buffers outlive the synchronous DPAPI call.
    // The returned allocation is copied before being released with LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &blob(&mut data),
                null(),
                &blob(&mut binding),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &blob(&mut data),
                null_mut(),
                &blob(&mut binding),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        data.fill(0);
        if ok == 0 || out.pbData.is_null() {
            return Err(LOCKED);
        }
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = bytes.to_vec();
        bytes.fill(0);
        LocalFree(out.pbData.cast());
        Ok(copy)
    }
}

#[cfg(not(windows))]
fn protect(_: &str, _: &str, _: Vec<u8>, _: bool) -> Result<Vec<u8>> {
    Err(Failure(
        "Сохранение паролей прокси доступно только в Windows.",
    ))
}

fn saved(db: &Connection, profile: &str, endpoint: &str) -> Result<Vec<u8>> {
    db.query_row("SELECT protected FROM profile_proxies WHERE profile=?1 AND endpoint=?2 AND protected IS NOT NULL",
        params![profile, endpoint], |row| row.get::<_,Vec<u8>>(0)).optional()?.ok_or(LOCKED)
}

fn with_login(mut url: Url, username: &str, password: &str) -> Result<Url> {
    if username.is_empty()
        || username.contains(':')
        || username.len() > 255
        || password.len() > 255
        || username
            .chars()
            .chain(password.chars())
            .any(char::is_control)
    {
        return Err(INVALID);
    }
    url.set_username(&username.replace('%', "%25"))
        .map_err(|_| INVALID)?;
    url.set_password(Some(&password.replace('%', "%25")))
        .map_err(|_| INVALID)?;
    Ok(url)
}

#[derive(Serialize)]
pub struct Login {
    username: String,
    password: String,
}

fn login(profile: &str, endpoint: &str, secret: Vec<u8>) -> Result<Login> {
    let mut data = protect(profile, endpoint, secret, false)?;
    let pair = serde_json::from_slice(&data);
    data.fill(0);
    let (username, password) = pair.map_err(|_| LOCKED)?;
    Ok(Login { username, password })
}

// Only the open profile editor requests the credentials. A workspace snapshot
// must never carry them, and a different endpoint cannot reuse them.
#[tauri::command]
pub async fn proxy_login(
    state: tauri::State<'_, Store>,
    profile: String,
    endpoint: String,
) -> Result<Login> {
    crate::worker(state, move |store| {
        let data = saved(&store.open()?, &profile, &endpoint)?;
        login(&profile, &endpoint, data)
    })
    .await
}

fn decode(url: Url, profile: &str, endpoint: &str, secret: Vec<u8>) -> Result<Url> {
    let login = login(profile, endpoint, secret)?;
    with_login(url, &login.username, &login.password)
}

pub fn save(db: &Connection, profile: &str, settings: Option<Settings>) -> Result<()> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM profiles WHERE id=?1 AND provider='codex' AND name<>'')",
        [profile],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(INVALID);
    }
    let Some(Settings {
        endpoint,
        enabled,
        auth,
    }) = settings
    else {
        db.execute("DELETE FROM profile_proxies WHERE profile=?1", [profile])?;
        return Ok(());
    };
    let url = parse(&endpoint)?;
    let secret = match auth {
        Auth::None => None,
        Auth::Keep => Some(saved(db, profile, &endpoint)?),
        Auth::Replace { username, password } => {
            with_login(url, &username, &password)?;
            let bytes = serde_json::to_vec(&(username, password)).map_err(|_| INVALID)?;
            Some(protect(profile, &endpoint, bytes, true)?)
        }
    };
    db.execute("INSERT OR REPLACE INTO profile_proxies(profile,endpoint,enabled,protected) VALUES(?1,?2,?3,?4)",
        params![profile,endpoint,enabled,secret])?;
    Ok(())
}

pub fn route(db: &Connection, profile: &str) -> Result<Option<Url>> {
    let row = db
        .query_row(
            "SELECT endpoint,protected FROM profile_proxies WHERE profile=?1 AND enabled=1",
            [profile],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<Vec<u8>>>(1)?)),
        )
        .optional()?;
    row.map(|(endpoint, secret)| {
        let url = parse(&endpoint)?;
        match secret {
            Some(data) => decode(url, profile, &endpoint, data),
            None => Ok(url),
        }
    })
    .transpose()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Service {
    IpWho,
    IpApi,
}

#[derive(Serialize)]
pub struct Location {
    ip: IpAddr,
    country: String,
    region: String,
    city: String,
}

fn location(body: &[u8]) -> Result<Location> {
    let obj: serde_json::Value = serde_json::from_slice(body).map_err(|_| FAILED)?;
    if obj["success"] == false || obj["error"] == true {
        return Err(FAILED);
    }
    let field = |key: &str| {
        obj[key]
            .as_str()
            .unwrap_or("")
            .chars()
            .filter(|c| !c.is_control())
            .take(100)
            .collect::<String>()
    };
    let country = if obj["country_name"].is_string() {
        field("country_name")
    } else {
        field("country")
    };
    Ok(Location {
        ip: field("ip").parse().map_err(|_| FAILED)?,
        country,
        region: field("region"),
        city: field("city"),
    })
}

async fn probe(url: Url, endpoint: &str) -> Result<Location> {
    // Explicit proxy only. Never retry a failed lookup using the direct route.
    let proxy = Proxy::all(url).map_err(|_| INVALID)?;
    let client = Client::builder()
        .no_proxy()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| FAILED)?;
    let mut response = client
        .get(endpoint)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| FAILED)?;
    if !response.status().is_success() {
        return Err(FAILED);
    }
    let mut body = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|_| FAILED)? {
        if body.len() + bytes.len() > 32768 {
            return Err(FAILED);
        }
        body.extend_from_slice(&bytes);
    }
    location(&body)
}

// Measure a TCP handshake to the proxy, excluding DNS, TLS and the IP service.
// A failed location lookup can still show that the proxy port was reachable.
pub(crate) async fn tcp_ping(url: &Url) -> Option<u64> {
    let host = url.host_str()?.trim_matches(['[', ']']);
    let port = url.port_or_known_default()?;
    tokio::time::timeout(Duration::from_secs(4), async {
        let addresses = tokio::net::lookup_host((host, port)).await.ok()?;
        for address in addresses {
            let start = Instant::now();
            if tokio::net::TcpStream::connect(address).await.is_ok() {
                return Some(start.elapsed().as_millis() as u64);
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    ping_ms: Option<u64>,
    #[serde(flatten)]
    location: Option<Location>,
}

async fn check(url: Url, endpoint: &str) -> Result<Report> {
    let (ping_ms, lookup) = tokio::join!(tcp_ping(&url), probe(url.clone(), endpoint));
    let location = match lookup {
        Ok(value) => Some(value),
        Err(_) if ping_ms.is_some() => None,
        Err(error) => return Err(error),
    };
    Ok(Report { ping_ms, location })
}

#[tauri::command]
pub async fn test_proxy(
    state: tauri::State<'_, Store>,
    profile: Option<String>,
    settings: Settings,
    service: Service,
) -> Result<Report> {
    let Settings { endpoint, auth, .. } = settings;
    let url = parse(&endpoint)?;
    let url = match auth {
        Auth::None => url,
        Auth::Keep => {
            let id = profile.ok_or(LOCKED)?;
            decode(url, &id, &endpoint, saved(&state.open()?, &id, &endpoint)?)?
        }
        Auth::Replace { username, password } => with_login(url, &username, &password)?,
    };
    check(
        url,
        match service {
            Service::IpWho => "https://ipwho.is/",
            Service::IpApi => "https://ipapi.co/json/",
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Change;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    fn settings(endpoint: &str, auth: Auth) -> Settings {
        Settings {
            endpoint: endpoint.into(),
            enabled: true,
            auth,
        }
    }

    #[test]
    fn local_profiles_keep_their_own_route_and_can_disable_or_remove_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store {
            file: temp.path().join("test.sqlite"),
            source: temp.path().join("unused"),
        };
        let edit = |proxy| Change::SetProxy {
            profile: "codex".into(),
            proxy,
        };
        let first = settings("https://proxy.invalid:443", Auth::None);
        store.apply(0, edit(Some(first))).unwrap();
        let mut second = settings("socks5://[::1]:1080", Auth::None);
        let snapshot = store
            .apply(
                1,
                Change::CreateProfile {
                    provider: "codex".into(),
                    name: "Other".into(),
                    proxy: Some(settings(&second.endpoint, Auth::None)),
                },
            )
            .unwrap();
        let id = snapshot.profiles[1].id.clone();
        let db = store.open().unwrap();
        assert_eq!(route(&db, "codex").unwrap().unwrap().scheme(), "https");
        assert_eq!(route(&db, &id).unwrap().unwrap().scheme(), "socks5");
        second.enabled = false;
        store
            .apply(
                2,
                Change::SetProxy {
                    profile: id.clone(),
                    proxy: Some(second),
                },
            )
            .unwrap();
        assert!(route(&db, &id).unwrap().is_none());
        assert!(!list(&db).unwrap()[&id].enabled);
        store.apply(3, edit(None)).unwrap();
        assert!(!list(&db).unwrap().contains_key("codex"));
        assert!(store
            .apply(4, edit(Some(settings("file:///bad", Auth::None))))
            .is_err());
    }

    #[cfg(windows)]
    #[test]
    fn proxy_editor_reads_only_its_own_login_while_the_workspace_never_contains_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store {
            file: temp.path().join("test.sqlite"),
            source: temp.path().join("unused"),
        };
        let db = store.open().unwrap();
        let endpoint = "https://proxy.invalid:3128";
        let auth = Auth::Replace {
            username: "fixture-user".into(),
            password: "fixture@@/%!".into(),
        };
        save(&db, "codex", Some(settings(endpoint, auth))).unwrap();
        let pair = login("codex", endpoint, saved(&db, "codex", endpoint).unwrap()).unwrap();
        assert_eq!(pair.username, "fixture-user");
        assert_eq!(pair.password, "fixture@@/%!");
        assert!(saved(&db, "other", endpoint).is_err());
        assert!(saved(&db, "codex", "https://other.invalid:443").is_err());
        let public = serde_json::to_string(&store.workspace().unwrap()).unwrap();
        assert!(!public.contains("fixture"));
        assert!(
            !String::from_utf8_lossy(&saved(&db, "codex", endpoint).unwrap()).contains("fixture")
        );
        assert!(save(
            &db,
            "codex",
            Some(settings("https://other.invalid:3128", Auth::Keep))
        )
        .is_err());
        save(&db, "codex", Some(settings(endpoint, Auth::Keep))).unwrap();
        let url = route(&db, "codex").unwrap().unwrap();
        assert_eq!(url.username(), "fixture-user");
        assert_eq!(url.password(), Some("fixture%40%40%2F%25!"));
    }

    #[test]
    fn validates_routes_and_reads_two_geolocation_formats() {
        for endpoint in [
            "https://host",
            "http://host:0",
            "http://host:8080/a",
            "socks5://host:65536",
            "ftp://host:22",
            "http://x:y@host:80",
            "https://bad host:10",
            "http://:80",
        ] {
            assert!(parse(endpoint).is_err());
        }
        let item = location(
            br#"{"ip":"203.0.113.1","success":true,"city":"A","country":"B","region":"C"}"#,
        )
        .unwrap();
        assert_eq!(item.city, "A");
        assert_eq!(item.country, "B");
        let item =
            location(br#"{"ip":"2001:db8::1","country":"GB","country_name":"United Kingdom"}"#)
                .unwrap();
        assert_eq!(item.country, "United Kingdom");
        assert!(location(br#"{"success":false,"ip":"192.0.2.1"}"#).is_err());
        assert!(location(br#"{"ip":"invalid"}"#).is_err());
    }

    #[tokio::test]
    async fn ping_is_available_even_if_the_lookup_service_fails() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let url = parse(&format!("http://{addr}")).unwrap();
        let remote = async {
            for _ in 0..2 {
                let (mut client, _) = server.accept().await.unwrap();
                let mut buf = [0; 128];
                if client.read(&mut buf).await.unwrap() > 0 {
                    client
                        .write_all(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n")
                        .await
                        .unwrap();
                }
            }
        };
        let (report, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(check(url, "http://127.0.0.1:80/"), remote)
        })
        .await
        .unwrap();
        let view = serde_json::to_value(report.unwrap()).unwrap();
        assert!(view["pingMs"].is_u64());
        assert!(view.get("ip").is_none());
        let full = serde_json::to_value(Report {
            ping_ms: Some(12),
            location: Some(location(br#"{"ip":"192.0.2.7","city":"Test"}"#).unwrap()),
        })
        .unwrap();
        assert_eq!(full["pingMs"], 12);
        assert_eq!(full["city"], "Test");
        assert_eq!(full["ip"], "192.0.2.7");
    }

    #[tokio::test]
    async fn lookup_uses_the_selected_http_or_socks_proxy() {
        for scheme in ["http", "socks5", "socks5h"] {
            let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = parse(&format!("{scheme}://{}", server.local_addr().unwrap())).unwrap();
            let exchange = async {
                let (mut client, _) = server.accept().await.unwrap();
                if scheme != "http" {
                    let mut hello = [0; 3];
                    client.read_exact(&mut hello).await.unwrap();
                    assert_eq!(hello, [5, 1, 0]);
                    client.write_all(&[5, 0]).await.unwrap();
                    let mut connect = [0; 4];
                    client.read_exact(&mut connect).await.unwrap();
                    assert_eq!(connect[..3], [5, 1, 0]);
                    let count = if connect[3] == 3 {
                        client.read_u8().await.unwrap() as usize
                    } else {
                        4
                    };
                    client.read_exact(&mut vec![0; count + 2]).await.unwrap();
                    client
                        .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 80])
                        .await
                        .unwrap();
                }
                let mut data = [0; 1024];
                let len = client.read(&mut data).await.unwrap();
                assert!(String::from_utf8_lossy(&data[..len]).starts_with("GET "));
                client.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"ip\":\"192.0.2.7\",\"city\":\"Sample\"}").await.unwrap();
            };
            let (response, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(probe(url, "http://127.0.0.1:80/"), exchange)
            })
            .await
            .unwrap();
            assert_eq!(response.unwrap().city, "Sample");
        }
    }

    #[tokio::test]
    async fn https_proxy_uses_tls_and_fails_closed() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let destination = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = parse(&format!("https://{}", listener.local_addr().unwrap())).unwrap();
        let target = format!("https://{}/", destination.local_addr().unwrap());
        let proxy = async {
            let (mut client, _) = listener.accept().await.unwrap();
            assert_eq!(client.read_u8().await.unwrap(), 22);
        };
        let (response, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(probe(url, &target), proxy)
        })
        .await
        .unwrap();
        assert!(response.is_err());
        assert!(
            tokio::time::timeout(Duration::from_millis(100), destination.accept())
                .await
                .is_err()
        );
    }
}
