//! Large repositories may contain many copies for different editors, or bulky
//! website assets. Fetch regular skill files only, pinned to a single commit.
use super::github::{get, valid_commit, Source, LARGE, NETWORK};
use super::{archive, Failure, Result};
use reqwest::{Client, Url};
use serde::Deserialize;
use std::collections::HashSet;
use tokio::task::JoinSet;

#[derive(Deserialize)]
struct Tree {
    truncated: bool,
    tree: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    mode: String,
    size: Option<usize>,
}

fn select(tree: Tree) -> Result<Vec<Entry>> {
    if tree.truncated || tree.tree.len() > 15_000 {
        return Err(LARGE);
    }
    let entries: Vec<_> = tree
        .tree
        .into_iter()
        .filter(|e| matches!(e.mode.as_str(), "100644" | "100755") && archive::safe(&e.path))
        .collect();
    let roots: HashSet<_> = entries
        .iter()
        .filter_map(|e| {
            if e.path.rsplit('/').next()? != "SKILL.md" {
                return None;
            }
            e.path.strip_suffix("SKILL.md")
        })
        .collect();
    // Prefer the shared Codex distribution over editor-specific mirrors.
    let selected: Vec<_> = roots
        .iter()
        .copied()
        .filter(|root| {
            let Some(name) = root
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
            else {
                return true;
            };
            let shared = format!(".agents/skills/{name}/");
            *root == shared || !roots.contains(shared.as_str())
        })
        .map(str::to_owned)
        .collect();
    if selected.len() > 256 {
        return Err(LARGE);
    }
    let mut files = Vec::new();
    let mut total = 0;
    for file in entries {
        if !selected.iter().any(|root| {
            file.path.strip_prefix(root) == Some("SKILL.md") || archive::sibling(root, &file.path)
        }) {
            continue;
        }
        let size = file.size.ok_or(NETWORK)?;
        if size > 2 * 1024 * 1024 || files.len() >= 512 {
            return Err(LARGE);
        }
        total += size;
        if total > 24 * 1024 * 1024 {
            return Err(LARGE);
        }
        files.push(file);
    }
    Ok(files)
}

pub(super) async fn fetch(http: Client, repo: &str, revision: Option<&str>) -> Result<Source> {
    let base = format!("https://api.github.com/repos/{repo}");
    let sha = if let Some(rev) = revision {
        rev.to_owned()
    } else {
        let request = http
            .get(format!("{base}/commits/HEAD"))
            .header("Accept", "application/vnd.github.sha");
        String::from_utf8(get(request, 128).await?)
            .map_err(|_| NETWORK)?
            .trim()
            .to_owned()
    };
    if !valid_commit(&sha) {
        return Err(NETWORK);
    }
    let request = http.get(format!("{base}/git/trees/{sha}?recursive=1"));
    let tree =
        serde_json::from_slice(&get(request, 6 * 1024 * 1024).await?).map_err(|_| NETWORK)?;
    let raw = Url::parse(&format!("https://raw.githubusercontent.com/{repo}/{sha}"))
        .map_err(|_| NETWORK)?;
    let mut pending = JoinSet::new();
    let mut files = Vec::new();
    for file in select(tree)? {
        if pending.len() >= 6 {
            files.push(
                pending
                    .join_next()
                    .await
                    .ok_or(NETWORK)?
                    .map_err(|_| NETWORK)??,
            );
        }
        let mut url = raw.clone();
        url.path_segments_mut()
            .map_err(|_| NETWORK)?
            .extend(file.path.split('/'));
        let request = http.get(url);
        pending.spawn(async move {
            let size = file.size.ok_or(NETWORK)?;
            let bytes = get(request, size).await?;
            if bytes.len() != size {
                return Err(NETWORK);
            }
            Ok::<_, Failure>((file.path, bytes))
        });
    }
    while let Some(file) = pending.join_next().await {
        files.push(file.map_err(|_| NETWORK)??);
    }
    files.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    Ok(Source::Files(sha, files))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> Entry {
        Entry {
            mode: "100644".into(),
            path: path.into(),
            size: Some(20),
        }
    }

    #[test]
    fn keeps_only_bounded_regular_files_belonging_to_the_shared_skill() {
        let files = select(Tree {
            truncated: false,
            tree: vec![
                file(".agents/skills/demo/SKILL.md"),
                file(".agents/skills/demo/reference/rules.md"),
                file(".agents/skills/demo/scripts/data.json"),
                file(".agents/skills/demo/scripts/Skill.md"),
                file(".agents/skills/demo/reference/skill.md"),
                file(".agents/skills/demo/scripts/../outside"),
                Entry {
                    mode: "120000".into(),
                    ..file(".agents/skills/demo/assets/link")
                },
                file(".claude/skills/demo/SKILL.md"),
                file("plugin/skills/demo/SKILL.md"),
                Entry {
                    size: Some(100_000_000),
                    ..file("site/assets/movie.mp4")
                },
            ],
        })
        .unwrap();
        assert_eq!(files.len(), 3);
        assert!(files
            .iter()
            .all(|f| f.path.starts_with(".agents/skills/demo/")));
        assert!(select(Tree {
            truncated: true,
            tree: vec![]
        })
        .is_err());
        assert!(select(Tree {
            truncated: false,
            tree: vec![
                file("SKILL.md"),
                Entry {
                    size: Some(3_000_000),
                    ..file("scripts/big")
                }
            ]
        })
        .is_err());
    }

    #[test]
    fn limits_skills_after_removing_editor_mirrors() {
        let mut tree = Vec::new();
        for n in 0..150 {
            tree.push(file(&format!(".agents/skills/s{n}/SKILL.md")));
            tree.push(file(&format!(".claude/skills/s{n}/SKILL.md")));
        }
        assert_eq!(
            select(Tree {
                truncated: false,
                tree
            })
            .unwrap()
            .len(),
            150
        );
    }

    #[tokio::test]
    #[ignore = "Public GitHub, no credentials. Previews only."]
    async fn live_impeccable() {
        let (sha, snapshot) = super::super::github::download("pbakaus/impeccable", None, false)
            .await
            .unwrap();
        assert!(valid_commit(&sha));
        let demo = snapshot
            .candidates
            .iter()
            .find(|c| c.name == "impeccable")
            .unwrap();
        assert!(demo.files.iter().any(|f| f.starts_with("reference/")));
        assert!(demo.files.iter().any(|f| f.starts_with("scripts/")));
        eprintln!("{}: {} supporting files", demo.path, demo.files.len());
    }
}
