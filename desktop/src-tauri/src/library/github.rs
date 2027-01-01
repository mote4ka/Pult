use super::{archive, repository, Failure, Result};
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

pub(super) const NETWORK: Failure =
    Failure("Не удалось получить данные с GitHub. Проверьте подключение и повторите попытку.");
pub(super) const LARGE: Failure = Failure("Ответ GitHub слишком большой.");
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

pub(super) async fn get(request: RequestBuilder, limit: usize) -> Result<Vec<u8>> {
    let mut res = request.send().await.map_err(|_| NETWORK)?;
    match res.status().as_u16() {
        200 if res.content_length().is_some_and(|n| n > limit as u64) => return Err(LARGE),
        200 => {}
        403 | 429 => return Err(Failure("GitHub ограничил запросы. Повторите позже.")),
        404 => return Err(Failure("Публичный репозиторий не найден.")),
        _ => return Err(NETWORK),
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > limit {
            return Err(LARGE);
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

fn hit(item: &Value) -> Option<Hit> {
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
}

// Direct links do not pass through search. Fetch the same bounded metadata
// independently so a rate limit cannot prevent previewing the actual files.
#[tauri::command]
pub(crate) async fn skill_repo_info(repo: String) -> Result<Hit> {
    let repo = repository(&repo)?;
    let request = client()?.get(format!("https://api.github.com/repos/{repo}"));
    let item: Value =
        serde_json::from_slice(&get(request, 128 * 1024).await?).map_err(|_| NETWORK)?;
    hit(&item).filter(|info| info.repo == repo).ok_or(NETWORK)
}

pub(super) const MAX_PAGE_SIZE: usize = 10;
const MAX_RESULTS: usize = 1000;

fn search_options(
    query: &str,
    page: usize,
    size: usize,
    stars: u64,
) -> Result<(String, usize, usize)> {
    if !matches!(size, 3 | 6 | MAX_PAGE_SIZE)
        || !(1..=MAX_RESULTS.div_ceil(size)).contains(&page)
        || stars > 1_000_000_000
    {
        return Err(QUERY);
    }
    let mut q = search_query(query)?;
    if stars > 0 {
        q.push_str(&format!(" stars:>={stars}"));
    }
    // GitHub refuses requests past hit 1000. The last partial page for sizes
    // 3 and 6 starts at offset 999 or 996, divisible by the remaining 1 or 4.
    let offset = (page - 1) * size;
    let take = size.min(MAX_RESULTS - offset);
    Ok((q, 1 + offset / take, take))
}

#[derive(Serialize)]
pub(crate) struct Page {
    hits: Vec<Hit>,
    total: u64,
    pages: usize,
}

#[tauri::command]
pub(crate) async fn search_skill_repos(
    query: String,
    page: usize,
    per_page: Option<usize>,
    min_stars: Option<u64>,
) -> Result<Page> {
    let size = per_page.unwrap_or(6);
    let (q, page, take) = search_options(&query, page, size, min_stars.unwrap_or_default())?;
    let mut url =
        reqwest::Url::parse("https://api.github.com/search/repositories").map_err(|_| NETWORK)?;
    url.query_pairs_mut()
        .append_pair("q", &q)
        .append_pair("per_page", &take.to_string())
        .append_pair("page", &page.to_string());
    let request = client()?.get(url);
    let data: Value =
        serde_json::from_slice(&get(request, 1024 * 1024).await?).map_err(|_| NETWORK)?;
    let hits = data["items"]
        .as_array()
        .ok_or(NETWORK)?
        .iter()
        .take(take)
        .filter_map(hit)
        .collect();
    let total = data["total_count"].as_u64().ok_or(NETWORK)?;
    Ok(Page {
        hits,
        total,
        pages: (total.min(MAX_RESULTS as u64) as usize).div_ceil(size),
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

pub(super) fn valid_commit(rev: &str) -> bool {
    rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(super) async fn download(
    repo: &str,
    revision: Option<&str>,
    search: bool,
) -> Result<(String, archive::Snapshot)> {
    static SEARCH: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    static DIRECT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let queue = if search { &SEARCH } else { &DIRECT };
    let permit = queue.acquire().await.map_err(|_| super::STALE)?;
    let source = fetch(repo, revision, search).await?;
    let can_retry = !search && matches!(source, Source::Archive(_));
    // A cancelled search drops network futures immediately. Blocking decompression
    // keeps its permit until it finishes, even if the caller goes away.
    let (sha, snapshot, _permit) = tauri::async_runtime::spawn_blocking(move || {
        let (sha, snapshot) = match source {
            Source::Archive(bytes) => (commit(&bytes).ok_or(NETWORK)?, archive::parse(&bytes)),
            Source::Files(sha, files) => (sha, archive::from_files(files, 0)),
        };
        Ok::<_, Failure>((sha, snapshot, permit))
    })
    .await
    .map_err(|_| NETWORK)??;
    if revision.is_some_and(|expected| expected != sha) {
        return Err(NETWORK);
    }
    let snapshot = match snapshot {
        Err(err) if can_retry && err.0 == LARGE.0 => {
            // A small download can exceed the budget during decompression.
            // Keep the exact revision reviewed, even if HEAD changes meanwhile.
            let Source::Files(_, files) = super::tree::fetch(client()?, repo, Some(&sha)).await?
            else {
                return Err(NETWORK);
            };
            archive::from_files(files, 0)?
        }
        result => result?,
    };
    if search {
        let text: usize = snapshot.candidates.iter().map(|s| s.text.len()).sum();
        let files: usize = snapshot.resources.values().map(Vec::len).sum();
        if text > 1024 * 1024 || files > 8 * 1024 * 1024 {
            return Err(LARGE);
        }
    }
    Ok((sha, snapshot))
}

pub(super) enum Source {
    Archive(Vec<u8>),
    Files(String, Vec<(String, Vec<u8>)>),
}

async fn fetch(repo: &str, revision: Option<&str>, search: bool) -> Result<Source> {
    let http = client()?;
    if revision.is_some_and(|sha| !valid_commit(sha)) {
        return Err(super::STORAGE);
    }
    let reference = revision.unwrap_or("HEAD");
    let limit = if search { 10 } else { 16 };
    match get(
        http.get(format!(
            "https://codeload.github.com/{repo}/tar.gz/{reference}"
        )),
        limit * 1024 * 1024,
    )
    .await
    {
        Ok(bytes) => Ok(Source::Archive(bytes)),
        // Search results are fetched speculatively. Only an explicit preview
        // or a repair may make the additional requests for a large repository.
        Err(err) if !search && (err.0 == LARGE.0 || err.0 == NETWORK.0) => {
            super::tree::fetch(http, repo, revision).await
        }
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Inspects the public design skill repository without installing"]
    async fn live_design_skill_preview() {
        let (revision, snapshot) = download("nextlevelbuilder/ui-ux-pro-max-skill", None, true)
            .await
            .unwrap();
        let design = snapshot
            .candidates
            .iter()
            .find(|c| c.name == "ui-ux-pro-max")
            .unwrap();
        assert!(design
            .files
            .iter()
            .any(|f| f.starts_with("data/") && f.ends_with(".csv")));
        assert!(design
            .files
            .iter()
            .any(|f| f.starts_with("scripts/") && f.ends_with(".py")));
        eprintln!(
            "{revision} · {} candidates · {} design files · {} bytes",
            snapshot.candidates.len(),
            design.files.len(),
            snapshot.resources.values().map(Vec::len).sum::<usize>()
        );
    }

    #[tokio::test]
    #[ignore = "Public GitHub, no credentials. Previews only, never installs."]
    async fn live_topic_and_humanizer_preview() {
        let hits = search_skill_repos("#agent-skill".into(), 1, None, None)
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
        let hits = search_skill_repos("unslop #agent-skill".into(), 1, None, None)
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
    fn cards_use_bounded_github_metadata() {
        let row = hit(&serde_json::json!({
            "full_name":"Team/Tools", "description":"文".repeat(300),
            "stargazers_count": 1234, "topics": ["a","b","c","d","e","f","g"]
        }))
        .unwrap();
        assert_eq!(row.repo, "team/tools");
        assert_eq!(row.description.chars().count(), 280);
        assert_eq!((row.stars, row.topics.len()), (1234, 6));
        let empty =
            hit(&serde_json::json!({"full_name":"team/empty", "description":null})).unwrap();
        assert!(empty.description.is_empty());
        assert!(hit(&serde_json::json!({"full_name":"team/../other"})).is_none());
    }

    #[tokio::test]
    #[ignore = "Public GitHub, reads repository metadata only"]
    async fn live_skill_card() {
        let row = skill_repo_info("https://github.com/pbakaus/impeccable".into())
            .await
            .unwrap();
        assert_eq!(row.repo, "pbakaus/impeccable");
        assert!(!row.description.is_empty());
        assert!(row.stars > 0);
    }

    #[test]
    fn filters_before_paginating_and_caps_the_last_page() {
        let (q, page, take) = search_options("#agent-skill", 167, 6, 250).unwrap();
        assert_eq!(q, "topic:agent-skill archived:false stars:>=250");
        assert_eq!((page, take), (250, 4));
        let (_, page, take) = search_options("demo", 334, 3, 0).unwrap();
        assert_eq!((page, take), (1000, 1));
        for (page, size) in [(0, 6), (1, 0), (1, 11), (168, 6), (101, 10)] {
            assert!(search_options("demo", page, size, 0).is_err());
        }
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
