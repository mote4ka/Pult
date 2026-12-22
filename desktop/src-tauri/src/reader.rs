//! An explicit, anonymous page preview. No browser state, scripts, cookies or subresources.
use crate::domain::{Failure, Result};
use dom_query::Document;
use reqwest::{header, redirect::Policy, Client, Url};
use std::{net::IpAddr, time::Duration};

const INVALID: Failure = Failure("Нужна публичная HTTPS-ссылка без логина и пароля.");
const PRIVATE: Failure = Failure("Локальные и служебные адреса недоступны. Проверьте DNS или VPN.");
const NETWORK: Failure = Failure("Не удалось загрузить страницу. Проверьте ссылку и сеть.");
const FORMAT: Failure = Failure("Поддерживаются страницы HTML и текстовые файлы в UTF-8.");
const LARGE: Failure = Failure("Страница больше 2 МБ. Выберите отдельный файл или статью.");
const LIMIT: usize = 2 * 1024 * 1024;
const EXCERPT: usize = 12_000;

fn validate(url: &Url) -> Result<&str> {
    let host = url.domain().ok_or(INVALID)?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 4096
        || !host.contains('.')
        || host.len() > 253
        || host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || matches!(
            host.rsplit('.').next(),
            Some("localhost" | "local" | "internal" | "lan" | "home" | "arpa" | "onion")
        )
    {
        return Err(INVALID);
    }
    Ok(host)
}

// Reject every mixed public/private answer as well as private-only DNS replies.
// IPv6 is restricted to current global unicast, excluding special-use prefixes.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => !matches!(
            v.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [168, 63, 129, 16]
        ),
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

// GitHub's README endpoint chooses the default branch and resolves filename casing.
fn source(mut url: Url) -> Result<Url> {
    url.set_fragment(None);
    if validate(&url)? != "github.com" {
        return Ok(url);
    }
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    if let [owner, repo, rest @ ..] = parts.as_slice() {
        let repo = repo.strip_suffix(".git").unwrap_or(repo);
        if ![*owner, repo].iter().all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        }) {
            return Ok(url);
        }
        if rest.is_empty() {
            return Url::parse(&format!(
                "https://api.github.com/repos/{owner}/{repo}/readme"
            ))
            .map_err(|_| INVALID);
        }
        if let ["blob", branch, file @ ..] = rest {
            if !file.is_empty() {
                return Url::parse(&format!(
                    "https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{}",
                    file.join("/")
                ))
                .map_err(|_| INVALID);
            }
        }
    }
    Ok(url)
}

fn extract(bytes: Vec<u8>, html: bool) -> Result<String> {
    if bytes.contains(&0) {
        return Err(FORMAT);
    }
    let mut text = String::from_utf8(bytes).map_err(|_| FORMAT)?;
    if html {
        let doc = Document::from(text.as_str());
        doc.select(
            "script,style,noscript,iframe,template,svg,nav,footer,form,[hidden],[aria-hidden=true]",
        )
        .remove();
        let main = doc.select_single("main, article, [role=main]");
        text = if main.exists() {
            main
        } else {
            doc.select_single("body")
        }
        .formatted_text()
        .to_string();
    }
    if text.trim().is_empty() {
        return Err(Failure(
            "Текст не найден. Возможно, сайту нужен вход или JavaScript.",
        ));
    }
    let mut clean = text
        .trim()
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'));
    let mut excerpt: String = clean.by_ref().take(EXCERPT).collect();
    if clean.next().is_some() {
        excerpt.push_str("\n[… текст сокращён]");
    }
    Ok(excerpt)
}

async fn fetch(mut url: Url) -> Result<String> {
    for _ in 0..=4 {
        let host = validate(&url)?;
        let addresses = tokio::net::lookup_host((host, 443))
            .await
            .map_err(|_| NETWORK)?
            .collect::<Vec<_>>();
        if addresses.is_empty() || addresses.iter().any(|a| !public(a.ip())) {
            return Err(PRIVATE);
        }
        // Keep TLS hostname checks but pin the exact validated answers for this hop.
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .resolve_to_addrs(host, &addresses)
            .connect_timeout(Duration::from_secs(6))
            .user_agent("Pult-Reader/1")
            .build()
            .map_err(|_| NETWORK)?;
        let accept = if host == "api.github.com" {
            "application/vnd.github.raw+json"
        } else {
            "text/html, text/plain, text/markdown, application/json"
        };
        let mut response = client
            .get(url.clone())
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_ENCODING, "identity")
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(NETWORK)?;
            url = url.join(location).map_err(|_| INVALID)?;
            url.set_fragment(None);
            continue;
        }
        if !response.status().is_success() {
            return Err(Failure(
                "Страница недоступна. Проверьте публичный доступ и лимиты сайта.",
            ));
        }
        let mime = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let html = matches!(mime.as_str(), "text/html" | "application/xhtml+xml");
        if !html
            && !mime.starts_with("text/")
            && !matches!(
                mime.as_str(),
                "application/json"
                    | "application/vnd.github.raw+json"
                    | "application/vnd.github.raw"
            )
        {
            return Err(FORMAT);
        }
        if response
            .content_length()
            .is_some_and(|len| len > LIMIT as u64)
        {
            return Err(LARGE);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
            if body.len() + chunk.len() > LIMIT {
                return Err(LARGE);
            }
            body.extend_from_slice(&chunk);
        }
        let text = tokio::task::spawn_blocking(move || extract(body, html))
            .await
            .map_err(|_| FORMAT)??;
        url.set_query(None);
        return Ok(format!("{url}\n\n{text}"));
    }
    Err(Failure("Слишком много перенаправлений на сайте."))
}

#[tauri::command]
pub async fn read_public_page(url: String) -> Result<String> {
    if url.len() > 4096 {
        return Err(INVALID);
    }
    let target = source(Url::parse(&url).map_err(|_| INVALID)?)?;
    tokio::time::timeout(Duration::from_secs(18), fetch(target))
        .await
        .map_err(|_| Failure("Сайт не ответил за 18 секунд."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_redirects_and_credentials() {
        let base = Url::parse("https://github.com/example/project").unwrap();
        for link in [
            "file:///etc/passwd",
            "http://example.com",
            "https://name:secret@example.org",
            "//127.0.0.1/",
            "//2130706433/",
            "//[::1]/",
            "//localhost",
            "//host.local",
            "//foo.org:8443",
            "//foo.org.",
        ] {
            assert!(validate(&base.join(link).unwrap()).is_err(), "{link}");
        }
        assert_eq!(
            validate(&base.join("../next").unwrap()).unwrap(),
            "github.com"
        );
    }

    #[test]
    fn rejects_special_addresses() {
        for addr in [
            "127.1.1.1",
            "100.100.100.200",
            "198.18.219.56",
            "10.0.0.1",
            "169.254.169.254",
            "172.31.0.1",
            "192.168.0.1",
            "0.0.0.0",
            "::ffff:192.168.1.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "2001:db8::1",
            "2002:1234::1",
        ] {
            assert!(!public(addr.parse().unwrap()), "{addr}");
        }
        for addr in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public(addr.parse().unwrap()));
        }
    }

    #[test]
    fn github_sources() {
        let read = |path: &str| {
            source(Url::parse(&format!("https://github.com/test/project{path}")).unwrap())
                .unwrap()
                .to_string()
        };
        assert_eq!(
            read(".git#readme"),
            "https://api.github.com/repos/test/project/readme"
        );
        assert_eq!(
            read("/blob/main/src/my%20file.rs#L8"),
            "https://raw.githubusercontent.com/test/project/main/src/my%20file.rs"
        );
        assert_eq!(
            read("/issues/1"),
            "https://github.com/test/project/issues/1"
        );
    }

    #[test]
    fn extracts_text_without_scripts_and_limits_unicode() {
        let page = "<nav>Links</nav><main>Текст &amp; код<script>secret</script><span hidden>bad</span></main>";
        assert_eq!(
            extract(page.as_bytes().to_vec(), true).unwrap(),
            "Текст & код"
        );
        assert!(extract(vec![0], false).is_err());
        assert!(extract("я".repeat(EXCERPT + 1).into_bytes(), false)
            .unwrap()
            .ends_with("текст сокращён]"));
    }
}
