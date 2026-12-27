use super::{archive, repository, Failure, Result};
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

const NETWORK: Failure =
    Failure("Не удалось получить данные с GitHub. Проверьте подключение и повторите попытку.");
const QUERY: Failure = Failure("Укажите название или тему GitHub в формате #agent-skills.");

fn client() -> Result<Client> {
    static HTTP: std::sync::OnceLock<Client> = std::sync::OnceLock::new();
    if let Some(http) = HTTP.get() {
        return Ok(http.clone());
    }
    let built = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(40))
        .connect_timeout(Duration::from_secs(10))
        .user_agent("Pult-Desktop")
        .build()
        .map_err(|_| NETWORK)?;
    Ok(HTTP.get_or_init(|| built).clone())
}

async fn get(request: RequestBuilder, limit: usize) -> Result<Vec<u8>> {
    let mut res = request.send().await.map_err(|_| NETWORK)?;
    match res.status().as_u16() {
        200 if res.content_length().is_some_and(|n| n > limit as u64) => {
            return Err(Failure("Ответ GitHub слишком большой."))
        }
        200 => {}
        403 | 429 => return Err(Failure("GitHub ограничил запросы. Повторите позже.")),
        404 => return Err(Failure("Публичный репозиторий не найден.")),
        _ => return Err(NETWORK),
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > limit {
            return Err(Failure("Ответ GitHub слишком большой."));
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn search_query(query: &str) -> Result<String> {
    let mut words = Vec::new();
    if query.len() > 160 {
        return Err(QUERY);
    }
    for word in query.split_whitespace() {
        if let Some(tag) = word.strip_prefix('#') {
            if tag.is_empty()
                || tag.len() > 50
                || !tag.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            {
                return Err(QUERY);
            }
            words.push(format!("topic:{}", tag.to_ascii_lowercase()));
        } else if word
            .chars()
            .all(|c| c.is_alphanumeric() || "-_.".contains(c))
        {
            words.push(word.to_owned());
        } else {
            return Err(QUERY);
        }
    }
    if words.is_empty() {
        return Err(QUERY);
    }
    if !words.iter().all(|word| word.starts_with("topic:")) {
        words.push("in:name,description,readme".into());
    }
    words.push("archived:false".into());
    Ok(words.join(" "))
}

#[derive(Serialize)]
pub(crate) struct Hit {
    repo: String,
    description: String,
    stars: u64,
    topics: Vec<String>,
}

pub(super) const PAGE_SIZE: usize = 6;

#[derive(Serialize)]
pub(crate) struct Page {
    hits: Vec<Hit>,
    more: bool,
}

#[tauri::command]
pub(crate) async fn search_skill_repos(query: String, page: usize) -> Result<Page> {
    if !(1..=1000usize.div_ceil(PAGE_SIZE)).contains(&page) {
        return Err(QUERY);
    }
    let q = search_query(&query)?;
    let mut url =
        reqwest::Url::parse("https://api.github.com/search/repositories").map_err(|_| NETWORK)?;
    url.query_pairs_mut()
        .append_pair("q", &q)
        .append_pair("per_page", &PAGE_SIZE.to_string())
        .append_pair("page", &page.to_string());
    let request = client()?.get(url);
    let data: Value =
        serde_json::from_slice(&get(request, 1024 * 1024).await?).map_err(|_| NETWORK)?;
    let hits = data["items"]
        .as_array()
        .ok_or(NETWORK)?
        .iter()
        .filter_map(|item| {
            let repo = repository(item["full_name"].as_str()?).ok()?;
            Some(Hit {
                repo,
                description: item["description"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(280)
                    .collect(),
                stars: item["stargazers_count"].as_u64().unwrap_or_default(),
                topics: item["topics"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .take(6)
                    .map(str::to_owned)
                    .collect(),
            })
        })
        .collect();
    let count = data["total_count"].as_u64().unwrap_or_default().min(1000);
    Ok(Page {
        hits,
        more: (page * PAGE_SIZE) < count as usize,
    })
}

// GitHub's git-archive embeds the exact commit in the global PAX comment.
// Reading it saves one REST request per hit on the unauthenticated search path.
fn commit(bytes: &[u8]) -> Option<String> {
    let decoder = flate2::read::GzDecoder::new(bytes);
    let mut tar = tar::Archive::new(decoder);
    let mut first = tar.entries().ok()?.raw(true).next()?.ok()?;
    if !first.header().entry_type().is_pax_global_extensions() || first.size() > 8192 {
        return None;
    }
    for field in first.pax_extensions().ok()?? {
        let field = field.ok()?;
        if field.key().ok()? == "comment" {
            let sha = field.value().ok()?;
            if valid_commit(sha) {
                return Some(sha.to_owned());
            }
        }
    }
    None
}

fn valid_commit(rev: &str) -> bool {
    rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(super) async fn download(
    repo: &str,
    revision: Option<&str>,
    search: bool,
) -> Result<(String, archive::Snapshot)> {
    let bytes = archive_bytes(repo, revision, search).await?;
    unpack(bytes, revision, search).await
}

pub(super) async fn archive_bytes(
    repo: &str,
    revision: Option<&str>,
    search: bool,
) -> Result<Vec<u8>> {
    let http = client()?;
    if revision.is_some_and(|sha| !valid_commit(sha)) {
        return Err(super::STORAGE);
    }
    let reference = revision.unwrap_or("HEAD");
    let limit = if search { 6 } else { 16 };
    get(
        http.get(format!(
            "https://codeload.github.com/{repo}/tar.gz/{reference}"
        )),
        limit * 1024 * 1024,
    )
    .await
}

pub(super) async fn unpack(
    bytes: Vec<u8>,
    revision: Option<&str>,
    search: bool,
) -> Result<(String, archive::Snapshot)> {
    let (sha, snapshot) = tauri::async_runtime::spawn_blocking(move || {
        let sha = commit(&bytes).ok_or(NETWORK)?;
        let snapshot = archive::parse(&bytes)?;
        if search {
            let text: usize = snapshot.candidates.iter().map(|s| s.text.len()).sum();
            let files: usize = snapshot.resources.values().map(Vec::len).sum();
            if text > 1024 * 1024 || files > 8 * 1024 * 1024 {
                return Err(Failure("Ответ GitHub слишком большой."));
            }
        }
        Ok((sha, snapshot))
    })
    .await
    .map_err(|_| NETWORK)??;
    if revision.is_some_and(|expected| expected != sha) {
        return Err(NETWORK);
    }
    Ok((sha, snapshot))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Public GitHub, no credentials. Previews only, never installs."]
    async fn live_topic_and_humanizer_preview() {
        let hits = search_skill_repos("#agent-skill".into(), 1)
            .await
            .unwrap()
            .hits;
        assert!(!hits.is_empty());
        let (sha, snapshot) = download("blader/humanizer", None, false).await.unwrap();
        assert_eq!(sha.len(), 40);
        assert!(snapshot.candidates.iter().any(|s| s.name == "humanizer"));
        eprintln!(
            "Verified {} public topic results and humanizer preview",
            hits.len()
        );
    }

    #[tokio::test]
    #[ignore = "Checks the public example repositories in the skill browser without installing"]
    async fn live_browser_repositories() {
        for repo in ["openai/skills", "anthropics/skills", "blader/humanizer"] {
            let (_, snapshot) = download(repo, None, false).await.unwrap();
            assert!(!snapshot.candidates.is_empty());
            eprintln!("{repo} · {} skills", snapshot.candidates.len());
        }
    }

    #[tokio::test]
    #[ignore = "Public GitHub search, isolated installation under a temporary directory"]
    async fn live_unslop_search_and_install() {
        let hits = search_skill_repos("unslop #agent-skill".into(), 1)
            .await
            .unwrap()
            .hits;
        for hit in hits {
            let Ok((revision, snapshot)) = download(&hit.repo, None, true).await else {
                continue;
            };
            let Some(item) = snapshot.candidates.iter().find(|c| c.name == "unslop") else {
                continue;
            };
            let path = item.path.clone();
            let temp = tempfile::tempdir().unwrap();
            eprintln!("Verified {} at {} from GitHub search", hit.repo, revision);
            let preview = super::super::Preview {
                ticket: "test".into(),
                repo: hit.repo,
                revision,
                snapshot,
            };
            super::super::install(temp.path(), &preview, &[path]).unwrap();
            assert_eq!(
                super::super::installed(temp.path()).unwrap()[0].skills[0].name,
                "unslop"
            );
            let store = super::super::Store {
                file: temp.path().join("test.db"),
                source: temp.path().join("legacy"),
            };
            let library = super::super::Library::default();
            let (count, paths) = super::super::repair(&store, &library).await.unwrap();
            assert_eq!(count, 0);
            let folder = paths[0].1.parent().unwrap();
            std::fs::rename(folder, temp.path().join("missing")).unwrap();
            assert_eq!(super::super::repair(&store, &library).await.unwrap().0, 1);
            assert!(paths[0].1.is_file());
            return;
        }
        panic!("no unslop skill on first search page");
    }

    #[test]
    fn search_topics_and_words_only() {
        assert_eq!(
            search_query("humanizer #Agent-Skills #writing").unwrap(),
            "humanizer topic:agent-skills topic:writing in:name,description,readme archived:false"
        );
        for bad in [" ", "#", "owner/repo", "topic:foo", "#a&b"] {
            assert!(search_query(bad).is_err());
        }
    }
}
