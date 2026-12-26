//! Interactive file tools only. Each query rebuilds a bounded, memory-only
//! index in one linked root. No search text is written to the project or sent.
use crate::{
    domain::{Failure, Result},
    files::{allowed, FileArea},
    permissions::{effective, Mode, Right},
    storage::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const STALE: Failure = Failure(
    "Изменились файл, папка или права. Сохраните черновик отдельно и откройте файл заново.",
);
const ACCESS: Failure = Failure("Проверьте разрешения на чтение, запись и сборку в проекте.");
const INVALID: Failure = Failure("Проверьте путь, размер и формат текста.");

#[derive(Deserialize)]
pub(crate) struct Scope {
    project: String,
    folder: String,
    slot: usize,
    policy: i64,
}

impl Scope {
    fn open(&self, store: &Store) -> Result<FileArea> {
        let area = store.file_area_at(&self.project, self.slot)?.ok_or(STALE)?;
        if area.policy != self.policy || area.root.to_str() != Some(self.folder.as_str()) {
            return Err(STALE);
        }
        Ok(area)
    }

    fn verify(&self, db: &rusqlite::Connection, area: &FileArea, right: Right) -> Result<()> {
        let policy: i64 = db.query_row(
            "SELECT policy FROM projects WHERE id=?1",
            [&self.project],
            |r| r.get(0),
        )?;
        if policy != self.policy
            || crate::storage::linked_roots(db, &self.project)? != area.grant.roots
        {
            return Err(STALE);
        }
        let rules = effective(db, &self.project)?;
        if rules.get(&Right::Read) != Some(&Mode::Allow)
            || !matches!(
                (right, rules.get(&right)),
                (_, Some(Mode::Allow)) | (Right::Build, Some(Mode::Ask))
            )
        {
            return Err(ACCESS);
        }
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub(crate) struct Index {
    scanned: usize,
    limited: bool,
    hits: Vec<Hit>,
}
#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    sample: String,
}

fn eligible(entry: &str) -> bool {
    let name = entry.trim_end_matches('/').to_ascii_lowercase();
    if !allowed(&name)
        || [
            "secret",
            "credential",
            "password",
            "token",
            "private",
            "keychain",
            "keystore",
            "passwd",
            "auth.",
            "cookie",
            "config.local",
            "service-account",
            "service_account",
        ]
        .iter()
        .any(|s| name.contains(s))
    {
        return false;
    }
    if entry.ends_with('/') {
        return !matches!(
            name.as_str(),
            "vendor"
                | "target"
                | "node_modules"
                | "out"
                | "build"
                | "dist"
                | "venv"
                | "coverage"
                | "__pycache__"
        );
    }
    matches!(
        name.rsplit_once('.').map(|(_, s)| s),
        Some(
            "rs" | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "mjs"
                | "py"
                | "md"
                | "txt"
                | "css"
                | "html"
                | "java"
                | "swift"
                | "go"
                | "cpp"
                | "c"
                | "h"
                | "vue"
                | "rb"
                | "kt"
                | "sql"
                | "rst"
        )
    )
}

fn search(store: &Store, scope: &Scope, query: &str) -> Result<Index> {
    let _active = store.activity(false)?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() || needle.len() > 256 {
        return Err(INVALID);
    }
    let mut area = scope.open(store)?;
    scope.verify(&store.open()?, &area, Right::Read)?;
    let mut index = Index::default();
    let mut dirs = std::collections::VecDeque::from([String::new()]);
    let mut count = 0;
    let mut bytes = 0;
    'scan: while let Some(dir) = dirs.pop_front() {
        let Ok(raw) = area.run(
            "project_list",
            if dir.is_empty() { "." } else { &dir },
            &Value::Null,
        ) else {
            index.limited = true;
            continue;
        };
        let entries: Vec<String> = serde_json::from_str(&raw).map_err(|_| INVALID)?;
        for entry in entries {
            if entry == "… (limit 300)" {
                index.limited = true;
                continue;
            }
            if !eligible(&entry) {
                continue;
            }
            count += 1;
            if count > 2000 || index.hits.len() >= 100 {
                index.limited = true;
                break 'scan;
            }
            let path = if dir.is_empty() {
                entry
            } else {
                format!("{dir}/{entry}")
            };
            if path.len() > 1024 {
                index.limited = true;
                continue;
            }
            if path.ends_with('/') {
                dirs.push_back(path.trim_end_matches('/').to_owned());
                continue;
            }
            let Ok(body) = area.run("project_read", &path, &Value::Null) else {
                index.limited = true;
                continue;
            };
            bytes += body.len();
            if bytes > 4 * 1024 * 1024 {
                index.limited = true;
                break 'scan;
            }
            let lower = body.to_lowercase();
            if [
                "private key-----",
                "api_key",
                "api-key",
                "apikey",
                "access_token",
                "authorization:",
                "password=",
                "password:",
                "bearer ",
                "ghp_",
                "github_pat_",
                "sk-proj-",
            ]
            .iter()
            .any(|s| lower.contains(s))
            {
                continue;
            }
            index.scanned += 1;
            if let Some((i, _)) = lower.lines().enumerate().find(|(_, s)| s.contains(&needle)) {
                let sample = body
                    .lines()
                    .nth(i)
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .take(180)
                    .collect();
                index.hits.push(Hit {
                    path,
                    line: i + 1,
                    sample,
                });
            } else if path.to_lowercase().contains(&needle) {
                index.hits.push(Hit {
                    path,
                    line: 0,
                    sample: String::new(),
                })
            }
        }
    }
    scope.verify(&store.open()?, &area, Right::Read)?;
    Ok(index)
}

#[derive(Deserialize)]
pub(crate) struct Edit {
    path: String,
    before: String,
    after: String,
}

fn apply(store: &Store, scope: &Scope, edit: &Edit, save: bool) -> Result<String> {
    let _active = store.activity(save)?;
    let mut area = scope.open(store)?;
    let mut db = store.open()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    scope.verify(&tx, &area, Right::Write)?;
    if edit.path.len() > 1024
        || !edit.path.split('/').all(allowed)
        || edit.after.len() > 512 * 1024
        || edit.after.contains('\0')
        || edit.before == edit.after
    {
        return Err(INVALID);
    }
    if area.run("project_read", &edit.path, &Value::Null)? != edit.before {
        return Err(STALE);
    }
    if !save {
        return crate::step_files::diff(&edit.path, &edit.before, &edit.after);
    }
    let owner = crate::writers::Writer::new(store)?;
    if owner
        .claim(store, "editor", &area.write_path(&edit.path)?)?
        .is_some()
    {
        return Err(STALE);
    }
    area.run("project_write", &edit.path, &json!({"content":edit.after}))
}

fn can_check(store: &Store, scope: &Scope, edit: &Edit) -> Result<()> {
    let mut area = scope.open(store)?;
    scope.verify(&store.open()?, &area, Right::Build)?;
    if !edit.path.ends_with(".py")
        || !edit.path.split('/').all(allowed)
        || area.run("project_read", &edit.path, &Value::Null)? != edit.before
    {
        return Err(STALE);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn search_project(
    state: tauri::State<'_, Store>,
    scope: Scope,
    query: String,
) -> Result<Index> {
    crate::worker(state, move |store| search(&store, &scope, &query)).await
}

#[tauri::command]
pub(crate) async fn edit_project_file(
    state: tauri::State<'_, Store>,
    scope: Scope,
    edit: Edit,
    save: bool,
) -> Result<String> {
    crate::worker(state, move |store| apply(&store, &scope, &edit, save)).await
}

#[tauri::command]
pub(crate) async fn check_project_file(
    state: tauri::State<'_, Store>,
    scope: Scope,
    edit: Edit,
    tests: String,
) -> Result<Option<crate::step_checks::Outcome>> {
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
    can_check(&state, &scope, &edit)?;
    let action = if tests.trim().is_empty() {
        "Проверить синтаксис"
    } else {
        "Выполнить файл и тесты"
    };
    if AsyncMessageDialog::new().set_title("Pult · Python 3.13")
        .set_description(format!("{action} в локальном Docker?\n{}\nВ контейнер поступят текст из редактора и тесты. Сеть и папки компьютера отключены.",edit.path))
        .set_level(MessageLevel::Warning).set_buttons(MessageButtons::YesNo).show().await!=MessageDialogResult::Yes{return Ok(None)}
    crate::worker(state, move |store| {
        let _active = store.activity(false)?;
        can_check(&store, &scope, &edit)?;
        let result = crate::step_checks::python(&edit.after, &tests)?;
        can_check(&store, &scope, &edit)?;
        Ok(Some(result))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn setup() -> (tempfile::TempDir, Store, Scope) {
        let (temp, store, _root, project) = crate::files::tests::fixture();
        let area = store.file_area(&project).unwrap().unwrap();
        (
            temp,
            store,
            Scope {
                project,
                slot: 1,
                policy: area.policy,
                folder: area.root.to_str().unwrap().into(),
            },
        )
    }
    #[test]
    fn search_excludes_private_paths_links_and_known_secret_markers() {
        let (temp, store, scope) = setup();
        let dir = std::path::Path::new(&scope.folder);
        fs::create_dir(dir.join("src")).unwrap();
        fs::create_dir(dir.join("node_modules")).unwrap();
        fs::write(dir.join("src/demo.py"), "first\nПример").unwrap();
        for path in [
            "credentials.txt",
            "secrets.py",
            "node_modules/demo.py",
            ".hidden.md",
            "a.key",
        ] {
            fs::write(dir.join(path), "пример").unwrap();
        }
        fs::write(dir.join("example.txt"), "пример\napi_key=local").unwrap();
        fs::write(temp.path().join("outside.md"), "пример").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path().join("outside.md"), dir.join("linked.md")).unwrap();
        let index = search(&store, &scope, "ПРИМЕР").unwrap();
        assert_eq!(index.scanned, 1);
        assert_eq!(index.hits.len(), 1);
        assert_eq!(index.hits[0].path, "src/demo.py");
        assert_eq!(index.hits[0].line, 2);
    }
    #[test]
    fn preview_save_and_undo_preserve_unrelated_changes_and_refuse_stale_text() {
        let (_temp, store, mut scope) = setup();
        let dir = std::path::PathBuf::from(&scope.folder);
        let path = dir.join("demo.py");
        fs::write(&path, "a=1").unwrap();
        fs::write(dir.join("other.txt"), "dirty").unwrap();
        let mut edit = Edit {
            path: "demo.py".into(),
            before: "a=1".into(),
            after: "a=2".into(),
        };
        can_check(&store, &scope, &edit).unwrap();
        assert!(apply(&store, &scope, &edit, false)
            .unwrap()
            .contains("+a=2"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "a=1");
        apply(&store, &scope, &edit, true).unwrap();
        std::mem::swap(&mut edit.before, &mut edit.after);
        apply(&store, &scope, &edit, true).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "a=1");
        assert_eq!(fs::read_to_string(dir.join("other.txt")).unwrap(), "dirty");
        fs::write(&path, "outside").unwrap();
        assert!(apply(&store, &scope, &edit, true).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside");
        scope.policy += 1;
        assert!(search(&store, &scope, "outside").is_err());
    }
    #[test]
    fn denied_rights_block_read_build_and_write() {
        let (_temp, store, scope) = setup();
        let edit = Edit {
            path: "a.py".into(),
            before: "x".into(),
            after: "y".into(),
        };
        fs::write(std::path::Path::new(&scope.folder).join("a.py"), "x").unwrap();
        let db = store.open().unwrap();
        let mut rules = effective(&db, &scope.project).unwrap();
        for right in [Right::Build, Right::Write, Right::Read] {
            rules.insert(right, Mode::Deny);
        }
        db.execute(
            "INSERT OR REPLACE INTO agent_projects(project,rules) VALUES(?1,?2)",
            [&scope.project, &serde_json::to_string(&rules).unwrap()],
        )
        .unwrap();
        assert!(search(&store, &scope, "x").is_err());
        assert!(apply(&store, &scope, &edit, true).is_err());
        assert!(can_check(&store, &scope, &edit).is_err());
    }
}
