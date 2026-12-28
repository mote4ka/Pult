//! The app server owns discovery and configuration. Never load a file named
//! by the webview or scan the project outside the project's permission model.
use super::{codex, Client, Config, Failure, Pipe, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

const UNAVAILABLE: Failure =
    Failure("Не удалось получить навыки Codex. Проверьте версию CLI и обновите список.");
const WRITE_FAILED: Failure = Failure("Не удалось подтвердить изменение навыка. Обновите список.");
const NOT_ENABLED: Failure =
    Failure("Навык отключён или его имя неоднозначно. Проверьте навыки выбранного профиля.");

#[derive(Deserialize, Serialize)]
struct Skill {
    name: String,
    description: String,
    scope: String,
    path: String,
    enabled: bool,
}

// CLI diagnostics can contain excerpts of a malformed file. Show its path
// without returning arbitrary YAML, server messages or raw configuration.
#[derive(Deserialize, Serialize)]
struct Issue {
    path: String,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Catalog {
    skills: Vec<Skill>,
    errors: Vec<Issue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    path: String,
    name: String,
    enabled: bool,
}

impl Catalog {
    fn parse(mut reply: Value, cwd: &Path) -> Result<Self> {
        let entries = reply["data"].as_array_mut().ok_or(UNAVAILABLE)?;
        if entries.len() != 1 || !codex::same_dir(&entries[0]["cwd"], cwd) {
            return Err(UNAVAILABLE);
        }
        let mut list: Self = serde_json::from_value(entries[0].take()).map_err(|_| UNAVAILABLE)?;
        list.skills
            .sort_by(|a, b| a.name.cmp(&b.name).then(a.path.cmp(&b.path)));
        Ok(list)
    }

    pub(crate) fn includes_shared(&self, expected: &[(String, std::path::PathBuf)]) -> bool {
        expected.iter().all(|(name, path)| {
            self.skills.iter().any(|skill| {
                skill.name == *name && codex::same_dir(&Value::String(skill.path.clone()), path)
            })
        })
    }

    fn read_manifest(&self, requested: &Path, roots: &[std::path::PathBuf]) -> Result<String> {
        let skill = self
            .skills
            .iter()
            .find(|s| s.enabled && Path::new(&s.path) == requested)
            .ok_or(NOT_ENABLED)?;
        let file = Path::new(&skill.path);
        if !file.is_absolute() || file.file_name() != Some("SKILL.md".as_ref()) {
            return Err(NOT_ENABLED);
        }
        let root = roots
            .iter()
            .find(|root| file.starts_with(root))
            .ok_or(NOT_ENABLED)?;
        let parent = file.parent().ok_or(NOT_ENABLED)?;
        // Walk from the trusted profile/work directory. Reject symlinks and
        // Windows reparse points, even when they occur before the skill folder.
        let mut current = root.parent().ok_or(NOT_ENABLED)?.to_owned();
        if current.ends_with(".agents/skills") {
            current.pop();
        }
        if current.ends_with(".agents") {
            current.pop();
        }
        crate::library::plain(&current, true)?;
        for part in parent
            .strip_prefix(&current)
            .map_err(|_| NOT_ENABLED)?
            .components()
        {
            if !matches!(part, std::path::Component::Normal(_)) {
                return Err(NOT_ENABLED);
            }
            current.push(part);
            crate::library::plain(&current, true)?;
        }
        crate::library::plain(file, false)?;
        crate::files::FileArea::read_skill_manifest(parent)
    }

    fn target(&self, change: &Change) -> Result<&Skill> {
        self.skills
            .iter()
            .find(|s| {
                s.path == change.path && s.name == change.name && Path::new(&s.path).is_absolute()
            })
            .ok_or(WRITE_FAILED)
    }

    fn inputs(&self, names: &[&str]) -> Result<Vec<Value>> {
        let mut parts = Vec::new();
        for name in names {
            let mut matching = self.skills.iter().filter(|s| s.name == *name).peekable();
            if matching.peek().is_none() {
                // A leading shell variable like $HOME is still ordinary text.
                continue;
            }
            let mut enabled = matching.filter(|s| s.enabled);
            let skill = enabled.next().ok_or(NOT_ENABLED)?;
            if enabled.next().is_some() || !Path::new(&skill.path).is_absolute() {
                return Err(NOT_ENABLED);
            }
            parts.push(json!({"type":"skill","name":skill.name,"path":skill.path}));
        }
        Ok(parts)
    }
}

// Read only the leading tokens of the user's own message. Never search
// transferred history, memories, attachments, or quoted snippets for commands.
pub(crate) fn mentions(text: &str) -> Vec<&str> {
    let mut names = Vec::new();
    for word in text.split_whitespace() {
        let Some(name) = word.strip_prefix('$') else {
            break;
        };
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
        {
            break;
        }
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

async fn list(pipe: &mut Pipe, id: u32, cwd: &Path) -> Result<Catalog> {
    let result = codex::rpc(
        pipe,
        id,
        "skills/list",
        json!({"cwds":[cwd],"forceReload":true}),
        UNAVAILABLE,
    )
    .await?;
    Catalog::parse(result, cwd)
}

async fn query(pipe: &mut Pipe, cwd: &Path, change: Option<Change>) -> Result<Catalog> {
    let current = list(pipe, 2, cwd).await?;
    let Some(change) = change else {
        return Ok(current);
    };
    let skill = current.target(&change)?;
    if skill.enabled == change.enabled {
        return Ok(current);
    }
    let result = codex::rpc(
        pipe,
        3,
        "skills/config/write",
        json!({"path":skill.path,"enabled":change.enabled}),
        WRITE_FAILED,
    )
    .await?;
    if result["effectiveEnabled"] != change.enabled {
        return Err(WRITE_FAILED);
    }
    let updated = list(pipe, 4, cwd).await?;
    if updated.target(&change)?.enabled != change.enabled {
        return Err(WRITE_FAILED);
    }
    Ok(updated)
}

pub(crate) async fn catalog(config: &Config, change: Option<Change>) -> Result<Catalog> {
    tokio::time::timeout(Duration::from_secs(25), async {
        let mut pipe = codex::initialize(config, &[]).await?;
        let result = query(&mut pipe, &config.cwd, change).await;
        pipe.finish().await;
        result
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

// Resolve the exact, enabled manifest lazily, without consuming messages
// on the active turn's app-server connection. No general hidden-file access.
pub(crate) fn roots(config: &Config) -> Vec<std::path::PathBuf> {
    let mut paths = vec![
        config.dir.join("skills"),
        config.cwd.join(".agents/skills/pult"),
    ];
    if let Some(home) = std::env::home_dir() {
        paths.push(home.join(".agents/skills"));
    }
    paths
}

pub(crate) async fn manifest(config: &Config, path: &Path) -> Result<String> {
    catalog(config, None)
        .await?
        .read_manifest(path, &roots(config))
}

impl Client {
    pub(crate) async fn skill_inputs(&mut self, config: &Config, text: &str) -> Result<Vec<Value>> {
        let names = mentions(text);
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let pipe = self.pipe.as_mut().ok_or(UNAVAILABLE)?;
        list(pipe, 50, &config.cwd).await?.inputs(&names)
    }
}

// Keep the active turn's response stream exclusively in the hands of its
// owner. A follow-up with a skill gets a separate, bounded discovery call.
pub(crate) async fn follow_up(config: &Config, names: &[&str]) -> Result<Vec<Value>> {
    catalog(config, None).await?.inputs(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    #[test]
    fn only_explicit_prefixes_in_user_text_are_resolved() {
        assert_eq!(
            mentions(" $alpha $beta-2 $alpha review"),
            ["alpha", "beta-2"]
        );
        for text in [
            "hello $other",
            "echo $PATH",
            "$../private",
            "$env:PATH",
            "\u{60}$code\u{60}",
            "$ foo",
        ] {
            assert!(mentions(text).is_empty());
        }
    }

    fn sample(root: &Path) -> Value {
        json!({"data":[{"cwd":root,"skills":[
            {"name":"demo","description":"Example","scope":"user","path":root.join("demo/SKILL.md"),"enabled":true,"interface":{"iconSmall":"ignored"}},
            {"name":"off","description":"Disabled","scope":"system","path":root.join("off/SKILL.md"),"enabled":false}
        ],"errors":[{"path":"broken/SKILL.md","message":"private excerpt"}]}]})
    }

    #[test]
    fn only_enabled_manifests_in_trusted_roots_are_readable() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(".agents/skills");
        let roots = [root.clone()];
        let list = Catalog::parse(sample(&root), &root).unwrap();
        for folder in ["demo", "off", "unknown"] {
            fs::create_dir_all(root.join(folder)).unwrap();
            fs::write(root.join(folder).join("SKILL.md"), "example").unwrap();
        }
        let demo = root.join("demo/SKILL.md");
        assert_eq!(list.read_manifest(&demo, &roots).unwrap(), "example");
        assert!(list
            .read_manifest(&demo, &[temp.path().join("unrelated")])
            .is_err());
        for path in [
            "off/SKILL.md",
            "unknown/SKILL.md",
            "demo/other.md",
            "demo/../off/SKILL.md",
        ] {
            assert!(list.read_manifest(&root.join(path), &roots).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_even_when_the_manifest_is_in_the_catalog() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let other = temp.path().join("elsewhere");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("SKILL.md"), "outside").unwrap();
        for link_directory in [true, false] {
            let root = temp.path().join(link_directory.to_string()).join("skills");
            let list = Catalog::parse(sample(&root), &root).unwrap();
            let folder = root.join("demo");
            let file = folder.join("SKILL.md");
            fs::create_dir_all(&root).unwrap();
            if link_directory {
                symlink(&other, &folder).unwrap();
            } else {
                fs::create_dir(&folder).unwrap();
                symlink(other.join("SKILL.md"), &file).unwrap();
            }
            assert!(list.read_manifest(&file, &[root]).is_err());
        }
    }

    #[test]
    fn catalog_is_scoped_and_changes_require_an_exact_match() {
        let root = std::env::temp_dir();
        assert!(Catalog::parse(sample(&root), &root.join("other")).is_err());
        let list = Catalog::parse(sample(&root), &root).unwrap();
        let data = json!(&list);
        assert_eq!(data["errors"], json!([{"path":"broken/SKILL.md"}]));
        assert!(data["skills"][0].get("interface").is_none());
        let mut change = Change {
            name: "demo".into(),
            path: root.join("other").to_string_lossy().into(),
            enabled: false,
        };
        assert!(list.target(&change).is_err());
        change.path = list.skills[0].path.clone();
        assert!(list.target(&change).is_ok());
        change.name = "off".into();
        assert!(list.target(&change).is_err());
    }

    #[test]
    fn only_unique_enabled_names_emit_native_skill_items() {
        let root = std::env::temp_dir();
        let mut data = sample(&root);
        let list = Catalog::parse(data.clone(), &root).unwrap();
        assert_eq!(
            list.inputs(&["demo", "HOME"]).unwrap(),
            [json!({"type":"skill","name":"demo","path":root.join("demo/SKILL.md")})]
        );
        assert!(list.inputs(&["off"]).is_err());
        data["data"][0]["skills"][1]["name"] = json!("demo");
        data["data"][0]["skills"][1]["enabled"] = json!(true);
        assert!(Catalog::parse(data, &root)
            .unwrap()
            .inputs(&["demo"])
            .is_err());
    }

    #[tokio::test]
    async fn shared_skill_visible_to_two_fresh_profiles_when_cli_installed() {
        let data = tempfile::tempdir().unwrap();
        let create = || {
            let profile = crate::domain::Profile {
                id: uuid::Uuid::new_v4().to_string(),
                provider: "codex".into(),
                name: "test".into(),
                enabled: true,
                event_kind: None,
                event_date: None,
            };
            Config::new(&profile, data.path()).unwrap()
        };
        let first = create();
        if !first.installed() {
            eprintln!("No Codex CLI installed, skipping discovery");
            return;
        }
        crate::library::tests::fixture(data.path());
        let expected = first
            .cwd
            .join(".agents/skills/pult/owner+repo/pult-shared-test/SKILL.md");
        let name = "pult-shared-test";
        let entries = catalog(&first, None)
            .await
            .unwrap()
            .inputs(&[name])
            .unwrap();
        assert_eq!(entries.len(), 1);
        assert!(codex::same_dir(&entries[0]["path"], &expected));
        let change = Change {
            name: name.into(),
            path: entries[0]["path"].as_str().unwrap().into(),
            enabled: false,
        };
        let updated = catalog(&first, Some(change)).await.unwrap();
        assert!(updated.inputs(&[name]).is_err());
        crate::library::tests::add_second(data.path());
        let again = catalog(&first, None).await.unwrap();
        assert!(again.inputs(&[name]).is_err());
        assert_eq!(again.inputs(&["other"]).unwrap().len(), 1);
        let fresh = catalog(&create(), None).await.unwrap();
        assert_eq!(fresh.inputs(&["other"]).unwrap().len(), 1);
        let store = crate::storage::Store {
            file: data.path().join("test.db"),
            source: data.path().join("unused"),
        };
        let library = crate::library::Library::default();
        let (count, paths) = crate::library::repair(&store, &library).await.unwrap();
        assert_eq!(count, 0);
        assert_eq!(paths.len(), 2);
        assert!(fresh.includes_shared(&paths) && again.includes_shared(&paths));
        assert!(again.read_manifest(&expected, &roots(&first)).is_err());
        assert!(fresh.read_manifest(&expected, &roots(&first)).is_ok());
        let other = fresh.inputs(&[name]).unwrap();
        assert_eq!(other.len(), 1);
        assert!(codex::same_dir(&other[0]["path"], &expected));
        eprintln!("Verified shared CLI discovery and profile isolation");
    }

    #[tokio::test]
    #[ignore = "Requires Codex CLI. Uses a new temporary profile and no model requests."]
    async fn local_skill_roundtrip() {
        let data = tempfile::tempdir().unwrap();
        let profile = crate::domain::Profile {
            id: uuid::Uuid::new_v4().to_string(),
            provider: "codex".into(),
            name: "test".into(),
            enabled: true,
            event_kind: None,
            event_date: None,
        };
        let config = Config::new(&profile, data.path()).unwrap();
        let file = |name: &str| -> PathBuf {
            let dir = config.dir.join("skills").join(name);
            fs::create_dir_all(&dir).unwrap();
            dir.join("SKILL.md")
        };
        fs::write(
            file("pult-example"),
            "---\nname: pult-example\ndescription: Check test discovery\n---\nTest\n",
        )
        .unwrap();
        fs::write(file("pult-broken"), "bad format").unwrap();
        let list = catalog(&config, None).await.unwrap();
        assert!(list.errors.iter().any(|e| e.path.contains("pult-broken")));
        let selected = list.inputs(&["pult-example"]).unwrap();
        let path = selected[0]["path"].as_str().unwrap();
        for enabled in [false, true] {
            let change = Change {
                path: path.into(),
                name: "pult-example".into(),
                enabled,
            };
            catalog(&config, Some(change)).await.unwrap();
            let fresh = catalog(&config, None).await.unwrap();
            assert_eq!(fresh.inputs(&["pult-example"]).is_ok(), enabled);
        }
    }
}
