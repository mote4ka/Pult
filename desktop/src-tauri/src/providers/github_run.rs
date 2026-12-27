//! Observe an existing public Actions run, never start or rerun one.
use super::{Channel, Duration, Event, Failure, FileArea, Result, Right, Value, INVALID};

const UNKNOWN: Failure = Failure("Could not verify the GitHub Actions run. Check it manually.");
const EXPIRED: Failure = Failure("GitHub Actions is still pending. No new run was started.");
pub(super) struct Run {
    repo: String,
    id: u64,
    sha: String,
}

impl Run {
    pub fn parse(name: &str) -> Result<Self> {
        let fields: Vec<_> = name.split(':').collect();
        let ["github", repo, id, sha] = fields.as_slice() else {
            return Err(INVALID);
        };
        let (owner, project) = repo.split_once('/').ok_or(INVALID)?;
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 100
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        };
        if !valid(owner)
            || !valid(project)
            || sha.len() != 40
            || !sha.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(INVALID);
        }
        let id = id.parse::<u64>().ok().filter(|n| *n > 0).ok_or(INVALID)?;
        Ok(Self {
            repo: repo.to_string(),
            id,
            sha: sha.to_ascii_lowercase(),
        })
    }

    fn observe(
        &self,
        data: &Value,
        attempt: &mut Option<u64>,
    ) -> Result<Option<(String, Option<i64>)>> {
        let number = data["run_attempt"].as_u64().ok_or(UNKNOWN)?;
        if data["id"] != self.id
            || data["head_sha"] != self.sha
            || !data["repository"]["full_name"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&self.repo))
            || *attempt.get_or_insert(number) != number
        {
            return Err(UNKNOWN);
        }
        match data["status"].as_str() {
            Some("queued" | "waiting" | "in_progress" | "pending" | "requested") => Ok(None),
            Some("completed") => {
                let conclusion = data["conclusion"].as_str().ok_or(UNKNOWN)?;
                let link = format!("https://github.com/{}/actions/runs/{}", self.repo, self.id);
                Ok(Some((
                    format!("{link} · attempt {number} · {conclusion}"),
                    Some(if conclusion == "success" { 0 } else { 1 }),
                )))
            }
            _ => Err(UNKNOWN),
        }
    }

    pub async fn watch(
        &self,
        area: &FileArea,
        stream: &Channel<Event>,
    ) -> Result<(String, Option<i64>)> {
        tokio::time::timeout(Duration::from_secs(45 * 60), self.poll(area, stream))
            .await
            .map_err(|_| EXPIRED)?
    }
    async fn poll(
        &self,
        area: &FileArea,
        stream: &Channel<Event>,
    ) -> Result<(String, Option<i64>)> {
        let client = reqwest::Client::builder()
            .user_agent("Pult-Desktop")
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| UNKNOWN)?;
        let url = format!(
            "https://api.github.com/repos/{}/actions/runs/{}",
            self.repo, self.id
        );
        let mut attempt = None;
        let mut previous = None;
        for _ in 0..45 {
            let rules = area.grant.check(&area.grant.store.open()?)?;
            if previous.as_ref() != Some(&rules) {
                area.grant
                    .authorize(
                        Right::GithubRead,
                        &[Right::Network],
                        &format!("{url} · {} · up to 45 polls", self.sha),
                        stream,
                    )
                    .await?;
                previous = Some(rules);
            }
            let mut response = client.get(&url).send().await.map_err(|_| UNKNOWN)?;
            match response.status().as_u16() {
                200 => {}
                403 | 429 => {
                    return Err(Failure(
                        "GitHub denied access or reached its API rate limit.",
                    ))
                }
                404 => return Err(Failure("Public GitHub Actions run not found.")),
                _ => return Err(UNKNOWN),
            }
            let mut buf = vec![];
            while let Some(bytes) = response.chunk().await.map_err(|_| UNKNOWN)? {
                if bytes.len() + buf.len() > 1024 * 1024 {
                    return Err(UNKNOWN);
                }
                buf.extend_from_slice(&bytes);
            }
            let data = serde_json::from_slice(&buf).map_err(|_| UNKNOWN)?;
            if let Some(result) = self.observe(&data, &mut attempt)? {
                return Ok(result);
            }
            // No model calls while waiting. The surrounding turn owns cancellation.
            for _ in 0..6 {
                tokio::time::sleep(Duration::from_secs(10)).await;
                stream
                    .send(Event::Heartbeat(crate::storage::now_millis()))
                    .map_err(|_| crate::chat::STOP)?;
            }
        }
        Err(EXPIRED)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn watch_binds_repo_sha_run_and_attempt() {
        let sha = "a".repeat(40);
        let run = Run::parse(&format!("github:org/repo:82:{sha}")).unwrap();
        assert!(Run::parse(&format!("github:org/../host:82:{sha}")).is_err());
        let mut data = json!({"id":82,"repository":{"full_name":"org/repo"},"head_sha":sha,"run_attempt":1,"status":"in_progress"});
        let mut attempt = None;
        assert!(run.observe(&data, &mut attempt).unwrap().is_none());
        data["status"] = json!("completed");
        for (s, exit) in [
            ("success", 0),
            ("failure", 1),
            ("cancelled", 1),
            ("skipped", 1),
        ] {
            data["conclusion"] = json!(s);
            assert_eq!(
                run.observe(&data, &mut attempt).unwrap().unwrap().1,
                Some(exit)
            );
        }
        for key in ["id", "head_sha", "repository", "run_attempt"] {
            let mut other = data.clone();
            other[key] = json!(2);
            assert!(run.observe(&other, &mut attempt).is_err());
        }
    }
}
