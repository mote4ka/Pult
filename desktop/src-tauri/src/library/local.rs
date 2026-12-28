//! Read-only inventory of user-installed skills. No CLI, profile creation or
//! tool execution. Paths supplied by the UI are never used for local reads.
use super::{archive, digest, github, plain, read_text, repository, Result, STORAGE};
use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Default, Serialize)]
pub(crate) struct Inventory {
    skills: Vec<LocalSkill>,
    errors: Vec<Issue>,
    limited: bool,
}

#[derive(Serialize)]
struct Issue {
    path: String,
}

#[derive(Serialize)]
struct LocalSkill {
    name: String,
    description: String,
    path: String,
    hash: String,
    origin: Option<String>,
}

fn declared_repo(text: &str) -> Option<String> {
    // Treat only explicit front matter fields as hints. Examples and arbitrary
    // URLs in the instructions have no bearing on the origin of a skill.
    let mut metadata = false;
    let mut indent = None;
    for line in text.lines().skip(1).take_while(|l| l.trim_end() != "---") {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let spaces = line.len() - trimmed.len();
        if spaces == 0 {
            metadata = line.trim_end() == "metadata:";
            indent = None;
        } else if !metadata || *indent.get_or_insert(spaces) != spaces {
            continue;
        }
        let Some((key, raw)) = line.trim().split_once(':') else {
            continue;
        };
        if matches!(key, "repository" | "source" | "repo") {
            if let Ok(repo) = repository(raw.trim().trim_matches(['"', '\''])) {
                return Some(repo);
            }
        }
    }
    None
}

fn locked_repo(lock: &serde_json::Value, folder: &str, name: &str) -> Option<String> {
    let entry = lock.get("skills")?.get(folder)?;
    if folder != name || entry.get("sourceType")?.as_str()? != "github" {
        return None;
    }
    repository(entry.get("source")?.as_str()?).ok()
}

fn missing(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

impl Inventory {
    fn issue(&mut self, path: &Path) {
        self.errors.push(Issue {
            path: path.to_string_lossy().into_owned(),
        });
    }

    fn scan(home: &Path) -> Self {
        let mut result = Self::default();
        let mut remaining = 16_384;
        let mut bytes = 32 * 1024 * 1024;
        for parent in [".codex", ".agents"] {
            let base = home.join(parent);
            let root = base.join("skills");
            if missing(&base) {
                continue;
            }
            if plain(&base, true).is_err() {
                result.issue(&root);
                continue;
            }
            if missing(&root) {
                continue;
            }
            // The skills installer records global installs next to .agents/skills.
            // Never apply that manifest to a same-named copy in .codex/skills.
            let lock = (parent == ".agents")
                .then(|| read_text(&base.join(".skill-lock.json"), 2 * 1024 * 1024).ok())
                .flatten()
                .and_then(|json| serde_json::from_str(&json).ok())
                .unwrap_or_default();
            let mut queue = std::collections::VecDeque::from([(root, 0)]);
            while let Some((dir, depth)) = queue.pop_front() {
                if plain(&dir, true).is_err() {
                    result.issue(&dir);
                    continue;
                }
                let skill = dir.join("SKILL.md");
                let leaf = depth > 0 && !missing(&skill);
                if leaf {
                    if result.skills.len() >= 2048 || bytes < archive::MAX_TEXT {
                        result.limited = true;
                        return result;
                    }
                    match read_text(&skill, archive::MAX_TEXT) {
                        Ok(text) => {
                            bytes -= text.len();
                            let body = text.trim_start_matches('\u{feff}');
                            if let Some((name, description)) = archive::fields(body) {
                                let origin = declared_repo(body).or_else(|| {
                                    if depth != 1 {
                                        return None;
                                    }
                                    locked_repo(&lock, dir.file_name()?.to_str()?, &name)
                                });
                                result.skills.push(LocalSkill {
                                    name,
                                    description,
                                    path: skill.to_string_lossy().into_owned(),
                                    hash: digest(&text),
                                    origin,
                                });
                            } else {
                                result.issue(&skill);
                            }
                        }
                        Err(_) => {
                            bytes -= archive::MAX_TEXT;
                            result.issue(&skill);
                        }
                    }
                }
                let Ok(entries) = fs::read_dir(&dir) else {
                    result.issue(&dir);
                    continue;
                };
                for entry in entries {
                    if remaining == 0 {
                        result.limited = true;
                        return result;
                    }
                    remaining -= 1;
                    let Ok(entry) = entry else {
                        result.issue(&dir);
                        continue;
                    };
                    let file = entry.file_name();
                    let name = file.to_string_lossy();
                    if name.starts_with('.')
                        || name == "SKILL.md"
                        || name == "node_modules"
                        || (leaf && name != "skills")
                    {
                        continue;
                    }
                    match entry.file_type() {
                        Ok(t) if t.is_dir() => {
                            if depth < 8 {
                                queue.push_back((entry.path(), depth + 1));
                            } else {
                                result.limited = true;
                            }
                        }
                        Ok(t) if t.is_file() => {}
                        _ => result.issue(&entry.path()),
                    }
                }
            }
        }
        result
    }
}

#[tauri::command]
pub(crate) async fn local_skills() -> Result<Inventory> {
    let home = std::env::home_dir()
        .filter(|p| p.is_absolute())
        .ok_or(STORAGE)?;
    tauri::async_runtime::spawn_blocking(move || Inventory::scan(&home))
        .await
        .map_err(|_| STORAGE)
}

#[derive(Serialize)]
pub(crate) struct RepoIndex {
    repo: String,
    entries: Vec<(String, String)>,
}

// Only the repository typed by the user leaves this machine. Do not disturb
// any active GitHub preview tickets when comparing old installations.
#[tauri::command]
pub(crate) async fn skill_repo_index(repo: String) -> Result<RepoIndex> {
    let repo = repository(&repo)?;
    let (_, snapshot) = github::download(&repo, None, false).await?;
    let entries = snapshot
        .candidates
        .iter()
        .map(|s| (s.name.clone(), digest(&s.text)))
        .collect();
    Ok(RepoIndex { repo, entries })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(home: &Path, folder: &str, body: &str) {
        let dir = home.join(folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), body).unwrap();
    }

    const ONE: &str = "---\r\nname: one\r\ndescription: First\r\n---\r\nLocal only";
    const TWO: &str = "---\nname: two\ndescription: >-\n  Second skill\nmetadata:\n  repository: https://github.com/Team/Pack.git\n---\nBody";

    #[test]
    fn offline_scan_skips_system_and_never_merges_names_or_exposes_bodies() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        assert!(Inventory::scan(home).skills.is_empty());
        assert_eq!(fs::read_dir(home).unwrap().count(), 0);
        write(home, ".codex/skills/.system/one", ONE);
        write(home, ".codex/skills/one", ONE);
        write(home, ".codex/skills/bundle/skills/two", TWO);
        write(home, ".agents/skills/one", ONE);
        fs::write(
            home.join(".agents/.skill-lock.json"),
            r#"{"skills":{"one":{"sourceType":"github","source":"owner/project"}}}"#,
        )
        .unwrap();
        let result = Inventory::scan(home);
        assert!(result.errors.is_empty());
        assert_eq!(result.skills.len(), 3);
        assert_eq!(result.skills[0].origin, None);
        assert_eq!(result.skills[0].hash, digest(ONE));
        assert_eq!(result.skills[1].origin.as_deref(), Some("team/pack"));
        assert_eq!(result.skills[2].origin.as_deref(), Some("owner/project"));
        assert!(!serde_json::to_string(&result)
            .unwrap()
            .contains("Local only"));
        assert_eq!(
            fs::read_to_string(home.join(".codex/skills/one/SKILL.md")).unwrap(),
            ONE
        );
    }

    #[test]
    fn scans_large_flat_collections_and_isolates_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        for n in 0..133 {
            write(home, &format!(".codex/skills/item-{n}"), ONE);
        }
        write(home, ".codex/skills/broken", "not a skill");
        write(
            home,
            ".codex/skills/large",
            &"x".repeat(archive::MAX_TEXT + 1),
        );
        let result = Inventory::scan(home);
        assert_eq!(result.skills.len(), 133);
        assert_eq!(result.errors.len(), 2);
        assert!(!result.limited);
        assert!(declared_repo(&format!("{ONE}\nrepository: owner/repo")).is_none());
        assert!(declared_repo("---\nsource: ../invalid\n---").is_none());
        let notes = "---\nmetadata:\n  notes: |\n    source: wrong/repo\n  repo: right/repo\n---";
        assert_eq!(declared_repo(notes).as_deref(), Some("right/repo"));
    }

    #[cfg(unix)]
    #[test]
    fn ignores_linked_roots_directories_and_files() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        write(home, "outside", ONE);
        let root = home.join(".codex/skills");
        fs::create_dir_all(root.join("file")).unwrap();
        symlink(home.join("outside"), home.join(".agents")).unwrap();
        symlink(home.join("outside"), root.join("folder")).unwrap();
        symlink(home.join("outside/SKILL.md"), root.join("file/SKILL.md")).unwrap();
        let result = Inventory::scan(home);
        assert!(result.skills.is_empty());
        assert_eq!(result.errors.len(), 3);
    }
}
