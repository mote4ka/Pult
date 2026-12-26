//! A completed answer is data, never a command. Each proposed file gets a private
//! Git working directory. We do not add branches, hooks or worktree metadata to
//! the user's repository. Only the reviewed file can cross back into the project.
use crate::{
    domain::{Failure, Result},
    files::{allowed, FileArea},
    permissions::{effective, Mode, Right},
    providers::digest,
    repository::identity,
    storage::Store,
};
use git2::{Repository, RepositoryInitOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const MISSING: Failure = Failure(
    "Подключите корневую рабочую папку Git с первым коммитом. Текстовые шаги работают без Git.",
);
const ACCESS: Failure = Failure("Проверьте разрешения на чтение, запись и просмотр Git в проекте.");
const STALE: Failure = Failure("Изменились шаг, файл, ветка или права. Обновите список правок.");
const INVALID: Failure =
    Failure("Выберите обычный текстовый файл в существующем каталоге проекта.");
const DAMAGED: Failure = Failure("Не удалось проверить отдельную рабочую копию. Файлы сохранены.");
const LIMIT: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Prepare {
        step: String,
        path: String,
        answer: String,
    },
    Apply {
        id: String,
        stamp: String,
    },
    Discard {
        id: String,
        stamp: String,
    },
}

#[derive(Serialize, Deserialize)]
struct Record {
    project: String,
    folder: String,
    policy: i64,
    step: String,
    task: String,
    path: String,
    base: String,
    branch: String,
    original: Option<String>,
    proposed: String,
    directory: String,
    seal: String,
}

#[derive(Serialize)]
pub(crate) struct Review {
    id: String,
    step: String,
    path: String,
    base: String,
    branch: String,
    directory: String,
    diff: String,
    conflict: Option<String>,
    stamp: String,
}

fn visible(path: &str) -> bool {
    path.len() <= 1024 && path.split('/').count() <= 48 && path.split('/').all(allowed)
}

fn repository(area: &FileArea) -> Result<(Repository, String, String)> {
    let repo = Repository::open(&area.root).map_err(|_| MISSING)?;
    if identity(repo.workdir().ok_or(MISSING)?)? != identity(&area.root)?
        || repo.state() != git2::RepositoryState::Clean
    {
        return Err(MISSING);
    }
    let head = repo.head().map_err(|_| MISSING)?;
    let branch = head.name().ok_or(MISSING)?.to_string();
    let oid = head.peel_to_commit().map_err(|_| MISSING)?.id().to_string();
    drop(head);
    Ok((repo, branch, oid))
}

fn source(repo: &Repository, base: &str, path: &str) -> Result<Option<String>> {
    let tree = repo
        .find_commit(base.parse().map_err(|_| INVALID)?)
        .and_then(|c| c.tree())
        .map_err(|_| STALE)?;
    match tree.get_path(Path::new(path)) {
        Ok(entry) if matches!(entry.filemode(), 0o100644 | 0o100755) => {
            let blob = repo.find_blob(entry.id()).map_err(|_| INVALID)?;
            if blob.size() > LIMIT || blob.is_binary() {
                return Err(INVALID);
            }
            Ok(Some(
                std::str::from_utf8(blob.content())
                    .map_err(|_| INVALID)?
                    .to_owned(),
            ))
        }
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(None),
        _ => Err(INVALID),
    }
}

// Sparse independent Git copy: materialize only the selected path at the
// pinned base. No history, secrets from other paths, filters or remotes.
fn checkout(
    dir: &Path,
    path: &str,
    base: &str,
    original: Option<&str>,
    proposed: &str,
) -> Result<()> {
    let mut opts = RepositoryInitOptions::new();
    opts.no_reinit(true).external_template(false);
    let git = Repository::init_opts(dir, &opts).map_err(|_| DAMAGED)?;
    let file = dir.join(path);
    fs::create_dir_all(file.parent().ok_or(INVALID)?).map_err(|_| INVALID)?;
    let mut index = git.index().map_err(|_| DAMAGED)?;
    if let Some(text) = original {
        fs::write(&file, text).map_err(|_| INVALID)?;
        index.add_path(Path::new(path)).map_err(|_| INVALID)?;
    }
    index.write().map_err(|_| DAMAGED)?;
    let tree = git
        .find_tree(index.write_tree().map_err(|_| DAMAGED)?)
        .map_err(|_| DAMAGED)?;
    let author = git2::Signature::now("Pult", "step@pult.invalid").map_err(|_| DAMAGED)?;
    git.commit(
        Some("HEAD"),
        &author,
        &author,
        &format!("Pult · {base}"),
        &tree,
        &[],
    )
    .map_err(|_| DAMAGED)?;
    fs::write(file, proposed).map_err(|_| INVALID)
}

// Protect additional files placed into a copy by a user. Never recursively
// delete a changed directory, a symlink, or a path supplied by the UI.
fn seal(dir: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    let mut todo = vec![dir.to_owned()];
    let mut budget = 8 * 1024 * 1024u64;
    let mut count = 0;
    while let Some(p) = todo.pop() {
        let mut files = vec![];
        for item in fs::read_dir(&p).map_err(|_| DAMAGED)? {
            count += 1;
            if count > 512 {
                return Err(DAMAGED);
            }
            files.push(item.map_err(|_| DAMAGED)?.path());
        }
        files.sort();
        for path in files {
            let m = path.symlink_metadata().map_err(|_| DAMAGED)?;
            let relative = path
                .strip_prefix(dir)
                .map_err(|_| DAMAGED)?
                .to_str()
                .ok_or(DAMAGED)?;
            hash.update(relative.as_bytes());
            hash.update([0, u8::from(m.is_dir())]);
            if m.is_dir() {
                todo.push(path)
            } else if m.is_file() {
                budget = budget.checked_sub(m.len()).ok_or(DAMAGED)?;
                hash.update(m.len().to_le_bytes());
                hash.update(fs::read(path).map_err(|_| DAMAGED)?);
            } else {
                return Err(DAMAGED);
            }
        }
    }
    Ok(format!("{:02x?}", hash.finalize().as_slice()))
}

fn check_rules(db: &rusqlite::Connection, project: &str) -> Result<()> {
    let rules = effective(db, project)?;
    for right in [Right::Read, Right::Write, Right::GitRead] {
        if rules.get(&right) != Some(&Mode::Allow) {
            return Err(ACCESS);
        }
    }
    Ok(())
}

fn fingerprint(task: &Value) -> String {
    let mut task = task.clone();
    if let Some(fields) = task.as_object_mut() {
        fields.remove("checks");
    }
    digest(&task.to_string())
}

fn saved_step<'a>(plan: &'a Value, step: &str) -> Result<&'a Value> {
    plan["tasks"]
        .as_array()
        .and_then(|tasks| {
            tasks
                .iter()
                .find(|t| t["id"] == step && t["state"] == "done")
        })
        .ok_or(STALE)
}

fn answer_text(raw: &str) -> Result<&str> {
    let trimmed = raw.trim();
    let value = if trimmed.starts_with("```") && trimmed.ends_with("\n```") {
        trimmed
            .split_once('\n')
            .and_then(|(_, v)| v.strip_suffix("```"))
            .ok_or(INVALID)?
    } else {
        raw
    };
    if value.trim().is_empty() || value.len() > LIMIT || value.contains('\0') {
        return Err(INVALID);
    }
    Ok(value)
}

// Only the reserved pultFiles envelope opts into per-path extraction.
// A plain answer is still treated as the entire contents of one file.
fn extract(raw: &str, path: &str) -> Result<(String, bool)> {
    let text = answer_text(raw)?;
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        if let Some(bundle) = value.get("pultFiles") {
            let files = bundle
                .as_array()
                .filter(|v| !v.is_empty() && v.len() <= 12)
                .ok_or(INVALID)?;
            let mut paths = std::collections::HashSet::new();
            let mut selection = None;
            for file in files {
                let key = file["path"]
                    .as_str()
                    .filter(|p| visible(p))
                    .ok_or(INVALID)?;
                if !paths.insert(key.to_lowercase()) {
                    return Err(INVALID);
                }
                let body = file["content"]
                    .as_str()
                    .filter(|s| !s.contains('\0') && s.len() <= LIMIT)
                    .ok_or(INVALID)?;
                if key == path {
                    selection = Some(body.to_owned())
                }
            }
            return Ok((selection.ok_or(INVALID)?, true));
        }
    }
    Ok((text.to_owned(), false))
}

fn private_dir(store: &Store, project: &str, folder: &str) -> Result<PathBuf> {
    let root = store.file.with_file_name(format!(
        "step-files-{}",
        digest(&json!([project, folder]).to_string())
    ));
    if let Err(e) = fs::create_dir(&root) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(DAMAGED);
        }
    }
    if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err(DAMAGED);
    }
    Ok(root)
}

fn load(root: &Path, project: &str) -> Result<Vec<(String, Record)>> {
    let mut result = vec![];
    for item in fs::read_dir(root).map_err(|_| DAMAGED)? {
        let entry = item.map_err(|_| DAMAGED)?;
        let id = entry.file_name().to_string_lossy().to_string();
        if uuid::Uuid::parse_str(&id).is_err() {
            continue;
        }
        let dir = entry.path();

        let data = dir.join("record.json");
        if !entry.file_type().is_ok_and(|t| t.is_dir())
            || fs::read_dir(&dir).map_err(|_| DAMAGED)?.count() != 2
            || !data
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 16384)
        {
            return Err(DAMAGED);
        }
        let record: Record =
            serde_json::from_slice(&fs::read(data).map_err(|_| DAMAGED)?).map_err(|_| DAMAGED)?;
        if record.project != project
            || !visible(&record.path)
            || record.directory != identity(&dir)?
        {
            return Err(DAMAGED);
        }
        result.push((id, record));
    }
    result.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(result)
}

fn check_target(area: &mut FileArea, repo: &Repository, r: &Record) -> Result<()> {
    let path = Path::new(&r.path);
    match repo.status_file(path) {
        Ok(status) if status.is_empty() => {}
        Err(e) if r.original.is_none() && e.code() == git2::ErrorCode::NotFound => {}
        _ => return Err(STALE),
    }
    area.write_path(&r.path)?;
    let existing = area.root.join(path);
    match existing.symlink_metadata() {
        Ok(meta) if meta.is_file() && r.original.is_some() => {
            let text = area.run("project_read", &r.path, &Value::Null)?;
            if Some(digest(&text)) != r.original {
                return Err(STALE);
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && r.original.is_none() => {}
        _ => return Err(STALE),
    }
    Ok(())
}

fn proposal(dir: &Path, r: &Record) -> Result<String> {
    let tree = dir.join("tree");
    if !tree.symlink_metadata().is_ok_and(|m| m.is_dir()) || seal(&tree)? != r.seal {
        return Err(DAMAGED);
    }
    let text = fs::read_to_string(tree.join(&r.path)).map_err(|_| DAMAGED)?;
    if digest(&text) != r.proposed {
        return Err(DAMAGED);
    }
    Ok(text)
}

pub(crate) fn diff(path: &str, old: &str, new: &str) -> Result<String> {
    let path = Some(Path::new(path));
    let mut patch = git2::Patch::from_buffers(old.as_bytes(), path, new.as_bytes(), path, None)
        .map_err(|_| INVALID)?;
    let bytes = patch.to_buf().map_err(|_| INVALID)?;
    std::str::from_utf8(&bytes)
        .map(str::to_owned)
        .map_err(|_| INVALID)
}

fn validated(
    repo: &Repository,
    area: &mut FileArea,
    plan: &Value,
    r: &Record,
    branch: &str,
    head: &str,
) -> Result<()> {
    let step = saved_step(plan, &r.step)?;
    if r.task != fingerprint(step)
        || r.policy != area.policy
        || r.base != head
        || r.branch != branch
        || r.folder != identity(&area.root)?
        || digest(&extract(step["answer"].as_str().ok_or(STALE)?, &r.path)?.0) != r.proposed
    {
        return Err(STALE);
    }
    check_target(area, repo, r)
}

fn step_files(store: &Store, project: &str, action: Action) -> Result<Vec<Review>> {
    let _active = store.activity(false)?;
    let _guard = crate::plan_runs::guard(store, project, true)?.ok_or(crate::plan_runs::BUSY)?;
    let mut area = store.file_area(project)?.ok_or(MISSING)?;
    let mut db = store.open()?;
    // Serialize the final permission, plan and file checks with project edits.
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    check_rules(&tx, project)?;
    if crate::storage::linked_roots(&tx, project)? != area.grant.roots {
        return Err(STALE);
    }
    let policy: i64 = tx.query_row(
        "SELECT policy FROM projects WHERE id=?1",
        [project],
        |row| row.get(0),
    )?;
    if policy != area.policy {
        return Err(STALE);
    }
    let body: String = tx
        .query_row(
            "SELECT body FROM local_documents WHERE project=?1 AND section='agents'",
            [project],
            |row| row.get(0),
        )
        .map_err(|_| STALE)?;
    let plan: Value = serde_json::from_str(&body).map_err(|_| STALE)?;
    let (repo, branch, head) = repository(&area)?;
    let root = private_dir(store, project, &identity(&area.root)?)?;
    let mut records = load(&root, project)?;
    if let Action::Prepare { step, path, answer } = &action {
        let (proposed, multiple) = extract(answer, path)?;
        if !visible(path)
            || records.len() >= 12
            || records.iter().any(|(_, r)| {
                r.step == *step && (!multiple || r.path.to_lowercase() == path.to_lowercase())
            })
        {
            return Err(Failure(
                "Проверьте путь. Допускается одна правка на файл в шаге и до 12 копий.",
            ));
        }
        let task = saved_step(&plan, step)?;
        if task["answer"].as_str() != Some(answer.as_str()) {
            return Err(STALE);
        }
        area.write_path(path)?;
        if let Some(profile) = task["model"]["profile"].as_str() {
            if !crate::storage::permitted(&tx, project, profile, true)? {
                return Err(ACCESS);
            }
        }
        let original = source(&repo, &head, path)?;
        if original.as_deref() == Some(proposed.as_str()) {
            return Err(Failure("Файл уже совпадает с ответом."));
        }
        let tmp = tempfile::Builder::new()
            .prefix("creating-")
            .tempdir_in(&root)
            .map_err(|_| DAMAGED)?;
        let tree = tmp.path().join("tree");
        checkout(&tree, path, &head, original.as_deref(), &proposed)?;
        let record = Record {
            project: project.into(),
            folder: identity(&area.root)?,
            policy,
            step: step.clone(),
            task: fingerprint(task),
            path: path.clone(),
            base: head.clone(),
            branch: branch.clone(),
            original: original.as_deref().map(digest),
            proposed: digest(&proposed),
            directory: String::new(),
            seal: seal(&tree)?,
        };
        let id = uuid::Uuid::new_v4().to_string();
        let dir = root.join(&id);
        fs::rename(tmp.path(), &dir).map_err(|_| DAMAGED)?;
        let record = Record {
            directory: identity(&dir)?,
            ..record
        };
        fs::write(
            dir.join("record.json"),
            serde_json::to_vec(&record).map_err(|_| DAMAGED)?,
        )
        .map_err(|_| DAMAGED)?;
        records.push((id, record));
    }

    let mut reviews = vec![];
    let mut selected = None;
    for (id, r) in &records {
        let dir = root.join(id);
        let text = proposal(&dir, r)?;
        let old = source(&repo, &r.base, &r.path)?;
        if old.as_deref().map(digest) != r.original {
            return Err(DAMAGED);
        }
        let same_target = records
            .iter()
            .any(|(other, b)| other != id && b.path.to_lowercase() == r.path.to_lowercase());
        let conflict = if same_target {
            Some("Два шага меняют один файл. Отклоните лишнюю правку.".into())
        } else if validated(&repo, &mut area, &plan, r, &branch, &head).is_err() {
            Some("Файл, ветка, права или шаг изменились. Копия сохранена.".into())
        } else {
            None
        };
        let stamp = digest(&json!([id, r, &conflict]).to_string());
        match &action {
            Action::Apply {
                id: target,
                stamp: seen,
            }
            | Action::Discard {
                id: target,
                stamp: seen,
            } if target == id => {
                if seen != &stamp {
                    return Err(STALE);
                }
                selected = Some((dir, r, text, conflict.is_some()));
                continue;
            }
            _ => {}
        }
        reviews.push(Review {
            id: id.clone(),
            step: r.step.clone(),
            path: r.path.clone(),
            base: r.base.clone(),
            branch: r.branch.clone(),
            directory: dir.join("tree").display().to_string(),
            diff: diff(&r.path, old.as_deref().unwrap_or_default(), &text)?,
            conflict,
            stamp,
        });
    }
    if matches!(action, Action::Apply { .. } | Action::Discard { .. }) {
        let (dir, r, text, conflict) = selected.ok_or(STALE)?;
        if matches!(action, Action::Apply { .. }) {
            if conflict {
                return Err(STALE);
            }
            if let Some(profile) = saved_step(&plan, &r.step)?["model"]["profile"].as_str() {
                if !crate::storage::permitted(&tx, project, profile, true)? {
                    return Err(ACCESS);
                }
            }
            let owner = crate::writers::Writer::new(store)?;
            if owner
                .claim(store, &r.step, &area.write_path(&r.path)?)?
                .is_some()
            {
                return Err(STALE);
            }
            let (live, current, oid) = repository(&area)?;
            validated(&live, &mut area, &plan, r, &current, &oid)?;
            area.run("project_write", &r.path, &json!({"content":text}))?;
        }
        if identity(&dir)? != r.directory || proposal(&dir, r)? != text {
            return Err(DAMAGED);
        }
        // Never sweep the parent or files a user added alongside the tree.
        fs::remove_dir_all(dir.join("tree")).map_err(|_| DAMAGED)?;
        fs::remove_file(dir.join("record.json")).map_err(|_| DAMAGED)?;
        fs::remove_dir(dir).map_err(|_| DAMAGED)?;
    }
    Ok(reviews)
}

#[tauri::command]
pub(crate) async fn plan_files(
    state: tauri::State<'_, Store>,
    project: String,
    request: Action,
) -> Result<Vec<Review>> {
    crate::worker(state, move |store| step_files(&store, &project, request)).await
}

fn check_source(
    store: &Store,
    project: &str,
    chosen: &[(String, String)],
) -> Result<Vec<(String, String)>> {
    if chosen.is_empty() || chosen.len() > 12 {
        return Err(INVALID);
    }
    let files = step_files(store, project, Action::List)?;
    let db = store.open()?;
    if !matches!(
        effective(&db, project)?.get(&Right::Build),
        Some(Mode::Allow | Mode::Ask)
    ) {
        return Err(ACCESS);
    }
    let area = store.file_area(project)?.ok_or(MISSING)?;
    let root = private_dir(store, project, &identity(&area.root)?)?;
    let records = load(&root, project)?;
    let mut group = None;
    let mut seen = std::collections::HashSet::new();
    let mut sources = vec![];
    for (id, stamp) in chosen {
        let view = files
            .iter()
            .find(|f| {
                f.id == *id && f.stamp == *stamp && f.conflict.is_none() && f.path.ends_with(".py")
            })
            .ok_or(STALE)?;
        if !seen.insert(id) || *group.get_or_insert(&view.step) != &view.step {
            return Err(INVALID);
        }
        let (_, r) = records.iter().find(|(key, _)| key == id).ok_or(STALE)?;
        if digest(&json!([id, &r, view.conflict]).to_string()) != *stamp {
            return Err(STALE);
        }
        sources.push((view.path.clone(), proposal(&root.join(id), r)?));
    }
    Ok(sources)
}

#[tauri::command]
pub(crate) async fn check_plan_file(
    state: tauri::State<'_, Store>,
    project: String,
    id: String,
    stamp: String,
    tests: String,
    modules: Option<Vec<(String, String)>>,
) -> Result<Option<crate::step_checks::Outcome>> {
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
    let mut chosen = vec![(id, stamp)];
    chosen.extend(modules.unwrap_or_default());
    let sources = {
        let (p, files) = (project.clone(), chosen.clone());
        crate::worker(state.clone(), move |store| check_source(&store, &p, &files)).await?
    };
    let mode = if tests.trim().is_empty() {
        "Проверить синтаксис"
    } else {
        "Выполнить первый файл и тесты"
    };
    let paths = sources
        .iter()
        .map(|(path, _)| path.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if AsyncMessageDialog::new().set_title("Pult · Python 3.13")
        .set_description(format!("{mode} в локальном Docker?\n{paths}\nВ контейнер поступят только указанные файлы и текст проверки. Доступ к сети и папкам компьютера отключён."))
        .set_level(MessageLevel::Warning).set_buttons(MessageButtons::YesNo).show().await!=MessageDialogResult::Yes{return Ok(None)}
    crate::worker(state, move |store| {
        let _active = store.activity(false)?;
        if check_source(&store, &project, &chosen)? != sources {
            return Err(STALE);
        }
        let result = crate::step_checks::python_files(&sources, &tests)?;
        check_source(&store, &project, &chosen)?;
        Ok(Some(result))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundle_splits_reviewed_paths_but_never_copies_all_files_on_apply() {
        let (_temp, store, root, p) = fixture();
        let package=json!({"pultFiles":[{"path":"run.py","content":"from tools import add"},{"path":"tools.py","content":"def add(x,y): return x+y"}]}).to_string();
        let body = json!({"tasks":[{"id":"a","state":"done","answer":package}]});
        store
            .open()
            .unwrap()
            .execute(
                "UPDATE local_documents SET body=?1 WHERE project=?2",
                [&body.to_string(), &p],
            )
            .unwrap();
        let prepare = |path: &str| Action::Prepare {
            step: "a".into(),
            path: path.into(),
            answer: package.clone(),
        };
        assert!(step_files(&store, &p, prepare("other.py")).is_err());
        step_files(&store, &p, prepare("run.py")).unwrap();
        let files = step_files(&store, &p, prepare("tools.py")).unwrap();
        assert_eq!(files.len(), 2);
        let ids = files
            .iter()
            .map(|f| (f.id.clone(), f.stamp.clone()))
            .collect::<Vec<_>>();
        let source = check_source(&store, &p, &ids).unwrap();
        assert_eq!(source.len(), 2);
        assert!(check_source(&store, &p, &[ids[0].clone(), ids[0].clone()]).is_err());
        for path in ["run.py", "tools.py"] {
            assert!(!root.join(path).exists())
        }
        step_files(
            &store,
            &p,
            apply(files.iter().find(|f| f.path == "tools.py").unwrap()),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("tools.py")).unwrap(),
            "def add(x,y): return x+y"
        );
        assert!(!root.join("run.py").exists());
        assert!(check_source(&store, &p, &ids).is_err());
        assert!(extract(r#"{"pultFiles":[{"path":"../x","content":"bad"}]}"#, "../x").is_err());
    }
    fn fixture() -> (tempfile::TempDir, Store, PathBuf, String) {
        let (dir, store, root, project) = crate::files::tests::fixture();
        let repo = Repository::init(&root).unwrap();
        let sig = git2::Signature::now("Pult", "step@pult.invalid").unwrap();
        let mut index = repo.index().unwrap();
        for name in ["first.txt", "second.txt", "private.txt"] {
            fs::write(root.join(name), "base\n").unwrap();
            index.add_path(Path::new(name)).unwrap();
        }
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "base", &tree, &[])
            .unwrap();
        fs::write(root.join("private.txt"), "unstaged").unwrap();
        fs::write(root.join("new.txt"), "untracked").unwrap();
        let body = json!({"tasks":[{"id":"a","state":"done","answer":"alpha\n"},{"id":"b","state":"done","answer":"beta\n"}]});
        store.open().unwrap().execute("INSERT INTO local_documents(project,section,version,body) VALUES(?1,'agents',1,?2)",[&project,&body.to_string()]).unwrap();
        (dir, store, root, project)
    }
    fn prepare(step: &str, path: &str) -> Action {
        Action::Prepare {
            step: step.into(),
            path: path.into(),
            answer: if step == "a" { "alpha\n" } else { "beta\n" }.into(),
        }
    }
    fn apply(r: &Review) -> Action {
        Action::Apply {
            id: r.id.clone(),
            stamp: r.stamp.clone(),
        }
    }
    fn discard(r: &Review) -> Action {
        Action::Discard {
            id: r.id.clone(),
            stamp: r.stamp.clone(),
        }
    }

    #[test]
    fn separate_step_checkouts_survive_restart_and_only_apply_the_reviewed_path() {
        let (_dir, db, root, p) = fixture();
        let a = step_files(&db, &p, prepare("a", "first.txt"))
            .unwrap()
            .pop()
            .unwrap();
        let b = step_files(&db, &p, prepare("b", "second.txt"))
            .unwrap()
            .pop()
            .unwrap();
        assert_ne!(a.directory, b.directory);
        assert!(a.diff.contains("+alpha"));
        assert!(a.conflict.is_none() && b.conflict.is_none());
        assert_eq!(
            fs::read_to_string(Path::new(&a.directory).join("first.txt")).unwrap(),
            "alpha\n"
        );
        assert!(!Path::new(&a.directory).join("private.txt").exists());
        assert_eq!(
            fs::read_to_string(root.join("first.txt")).unwrap(),
            "base\n"
        );
        assert_eq!(step_files(&db.clone(), &p, Action::List).unwrap().len(), 2);
        step_files(&db, &p, discard(&b)).unwrap();
        step_files(&db, &p, apply(&a)).unwrap();
        assert!(step_files(&db, &p, apply(&a)).is_err());
        assert_eq!(
            fs::read_to_string(root.join("first.txt")).unwrap(),
            "alpha\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("second.txt")).unwrap(),
            "base\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("private.txt")).unwrap(),
            "unstaged"
        );
        assert_eq!(
            fs::read_to_string(root.join("new.txt")).unwrap(),
            "untracked"
        );
    }

    #[test]
    fn conflicts_stale_inputs_and_revoked_writes_block_apply() {
        let (_dir, db, root, p) = fixture();
        let first = step_files(&db, &p, prepare("a", "first.txt"))
            .unwrap()
            .pop()
            .unwrap();
        let both = step_files(&db, &p, prepare("b", "first.txt")).unwrap();
        assert!(both.iter().all(|r| r.conflict.is_some()));
        assert!(step_files(&db, &p, apply(&first)).is_err());
        step_files(
            &db,
            &p,
            discard(both.iter().find(|r| r.step == "b").unwrap()),
        )
        .unwrap();
        fs::write(root.join("first.txt"), "my edit").unwrap();
        assert!(step_files(&db, &p, apply(&first)).is_err());
        fs::write(root.join("first.txt"), "base\n").unwrap();
        let con = db.open().unwrap();
        let mut rules = effective(&con, &p).unwrap();
        rules.insert(Right::Write, Mode::Deny);
        con.execute(
            "INSERT OR REPLACE INTO agent_projects(project,rules) VALUES(?1,?2)",
            [&p, &serde_json::to_string(&rules).unwrap()],
        )
        .unwrap();
        assert!(step_files(&db, &p, apply(&first)).is_err());
        assert_eq!(
            fs::read_to_string(root.join("first.txt")).unwrap(),
            "base\n"
        );
    }

    #[test]
    fn no_overwriting_untracked_files_or_unreviewed_content() {
        let (_dir, db, root, p) = fixture();
        for path in [
            "../other",
            "/absolute",
            ".git/config",
            "tokens.json",
            "a//b",
        ] {
            assert!(step_files(&db, &p, prepare("a", path)).is_err());
        }
        let first = step_files(&db, &p, prepare("a", "new.txt"))
            .unwrap()
            .pop()
            .unwrap();
        assert!(first.conflict.is_some());
        assert!(step_files(&db, &p, apply(&first)).is_err());
        step_files(&db, &p, discard(&first)).unwrap();
        let add = step_files(&db, &p, prepare("a", "other.txt"))
            .unwrap()
            .pop()
            .unwrap();
        step_files(&db, &p, apply(&add)).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("other.txt")).unwrap(),
            "alpha\n"
        );
        let b = step_files(&db, &p, prepare("b", "second.txt"))
            .unwrap()
            .pop()
            .unwrap();
        fs::write(Path::new(&b.directory).join("untouched.txt"), "mine").unwrap();
        assert!(step_files(&db, &p, discard(&b)).is_err());
        assert!(Path::new(&b.directory).join("untouched.txt").exists());
    }
}
