//! One application library, visible through the working directory shared by
//! Pult's Codex sessions. Profile homes and project folders stay untouched.
mod archive;
pub(crate) mod disk;
pub(crate) mod local;
mod repair;
mod tree;
pub(crate) use repair::repair;
pub(crate) mod github;

use crate::domain::{Failure, Result};
use crate::providers::{digest, skills::mentions};
use crate::storage::Store;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

const INVALID: Failure = Failure("Некорректный адрес репозитория GitHub.");
const STORAGE: Failure = Failure("Не удалось проверить общую библиотеку навыков.");
const STALE: Failure = Failure("Обновите предпросмотр навыков и повторите попытку.");
const CONFLICT: Failure = Failure("Набор или навык с таким именем уже установлен.");
const BASE: [&str; 4] = ["chat-workdir", ".agents", "skills", "pult"];

fn component(s: &str) -> bool {
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !s.is_empty()
        && s.len() <= 120
        && !s.starts_with('.')
        && !s.ends_with(['.', ' '])
        && !s
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p)
                .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
        })
}

fn repository(raw: &str) -> Result<String> {
    let raw = raw.trim().trim_end_matches('/');
    let raw = raw.strip_prefix("https://github.com/").unwrap_or(raw);
    let raw = raw.strip_suffix(".git").unwrap_or(raw);
    let (owner, repo) = raw.split_once('/').ok_or(INVALID)?;
    if owner.len() > 39
        || repo.len() > 100
        || !component(owner)
        || !component(repo)
        || !owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || !repo
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(INVALID);
    }
    Ok(raw.to_ascii_lowercase())
}

// Disk sources use an owner that GitHub cannot accept.
fn package_id(raw: &str) -> Result<String> {
    if let Some(name) = raw.strip_prefix("_local/") {
        if component(name)
            && name.len() <= 100
            && name
                .chars()
                .all(|c| c.is_alphanumeric() || "-_.".contains(c))
        {
            return Ok(raw.into());
        }
        return Err(INVALID);
    }
    repository(raw)
}

fn key(repo: &str) -> String {
    repo.replace('/', "+")
}

fn data(store: &Store) -> Result<&Path> {
    store.file.parent().ok_or(STORAGE)
}

pub(crate) fn plain(path: &Path, dir: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(|_| STORAGE)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(STORAGE);
        }
    }
    if (dir && meta.is_dir()) || (!dir && meta.is_file()) {
        Ok(())
    } else {
        Err(STORAGE)
    }
}

fn root(data: &Path, create: bool) -> Result<Option<PathBuf>> {
    let mut path = data.to_owned();
    for part in BASE {
        path.push(part);
        if create {
            match fs::create_dir(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(STORAGE),
                _ => {}
            }
        } else if fs::symlink_metadata(&path)
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Ok(None);
        }
        plain(&path, true)?;
    }
    Ok(Some(path))
}

fn read_text(path: &Path, max: usize) -> Result<String> {
    plain(path, false)?;
    let mut text = String::new();
    fs::File::open(path)
        .map_err(|_| STORAGE)?
        .take(max as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|_| STORAGE)?;
    if text.len() > max {
        return Err(STORAGE);
    }
    Ok(text)
}

#[derive(Serialize, Deserialize)]
struct Entry {
    name: String,
    description: String,
    hash: String,
    #[serde(default)]
    commit: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    files: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Pack {
    repo: String,
    revision: String,
    skills: Vec<Entry>,
}

fn read_pack(path: &Path) -> Result<Pack> {
    plain(path, true)?;
    let mut pack: Pack =
        serde_json::from_str(&read_text(&path.join("pult.json"), 2 * 1024 * 1024)?)
            .map_err(|_| STORAGE)?;
    if package_id(&pack.repo)? != pack.repo
        || path.file_name().and_then(|s| s.to_str()) != Some(key(&pack.repo).as_str())
        || pack.skills.iter().any(|e| !component(&e.name))
    {
        return Err(STORAGE);
    }
    // Older packs stored a single source commit for every skill. Once the
    // user adds more, each entry keeps its own commit and revision identifies
    // the whole selection, including changes within the very same commit.
    for entry in &mut pack.skills {
        if entry.commit.is_empty() {
            entry.commit.clone_from(&pack.revision);
        }
    }
    Ok(pack)
}

fn installed(data: &Path) -> Result<Vec<Pack>> {
    let Some(base) = root(data, false)? else {
        return Ok(Vec::new());
    };
    let mut packs = Vec::new();
    for entry in fs::read_dir(base).map_err(|_| STORAGE)? {
        let path = entry.map_err(|_| STORAGE)?.path();
        if path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.contains('+'))
        {
            packs.push(read_pack(&path)?);
        }
    }
    packs.sort_by(|a, b| a.repo.cmp(&b.repo));
    Ok(packs)
}

#[tauri::command]
pub(crate) async fn shared_skills(state: State<'_, Store>) -> Result<Vec<Pack>> {
    installed(data(&state)?)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    ticket: String,
    repo: String,
    revision: String,
    #[serde(flatten)]
    snapshot: archive::Snapshot,
}

#[derive(Default)]
struct Browser {
    request: u64,
    preview: Option<Preview>,
    loaded_at: Option<std::time::Instant>,
    cached: Option<(std::time::Instant, Preview)>,
    pending: Option<(String, tokio::sync::oneshot::Sender<()>)>,
}

impl Browser {
    fn start(&mut self) -> u64 {
        self.pending = None; // dropping the sender interrupts the previous download
        self.loaded_at = None;
        self.request += 1;
        self.preview = None;
        self.request
    }

    fn publish(&mut self, request: u64, preview: Preview) -> Result<()> {
        if self.request != request {
            return Err(STALE);
        }
        self.pending = None;
        self.loaded_at.get_or_insert_with(std::time::Instant::now);
        self.preview = Some(preview);
        Ok(())
    }

    fn discard(&mut self, ticket: &str, cache: bool) {
        if self
            .pending
            .as_ref()
            .is_some_and(|(batch, _)| batch == ticket)
        {
            self.start();
        } else if self.selection(ticket).is_ok() {
            if let Some(mut old) = self.preview.take().filter(|_| cache) {
                old.ticket.clear();
                self.cached = self.loaded_at.take().map(|at| (at, old));
            }
        }
    }

    fn reuse(&mut self, repo: &str) -> Option<Preview> {
        let (at, mut previous) = self.cached.take()?;
        if previous.repo != repo || at.elapsed().as_secs() >= 60 {
            return None;
        }
        self.loaded_at = Some(at);
        previous.ticket = uuid::Uuid::new_v4().to_string();
        Some(previous)
    }

    fn selection(&self, ticket: &str) -> Result<&Preview> {
        self.preview
            .as_ref()
            .filter(|p| p.ticket == ticket)
            .ok_or(STALE)
    }
}

#[derive(Default)]
pub(crate) struct Library(Mutex<[Browser; github::MAX_PAGE_SIZE + 2]>);

#[tauri::command]
pub(crate) fn discard_skill_preview(library: State<'_, Library>, ticket: String) -> Result<()> {
    for (index, slot) in library
        .0
        .lock()
        .map_err(|_| STORAGE)?
        .iter_mut()
        .enumerate()
    {
        slot.discard(&ticket, index != 0 && index <= github::MAX_PAGE_SIZE);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn preview_skills(
    library: State<'_, Library>,
    repo: String,
    slot: Option<usize>,
    batch: String,
    refresh: Option<bool>,
) -> Result<serde_json::Value> {
    let repo = repository(&repo)?;
    // Slot 0 is for a direct repository. Each search result has its own
    // bounded snapshot so another download cannot invalidate its install button.
    let index = slot.unwrap_or_default();
    if index > github::MAX_PAGE_SIZE {
        return Err(STALE);
    }
    uuid::Uuid::parse_str(&batch).map_err(|_| STALE)?;
    let (sender, cancelled) = tokio::sync::oneshot::channel();
    let (request, cached) = {
        let mut slots = library.0.lock().map_err(|_| STORAGE)?;
        let slot = slots.get_mut(index).ok_or(STALE)?;
        let request = slot.start();
        slot.pending = Some((batch, sender));
        if refresh.unwrap_or(false) {
            slot.cached = None;
        }
        (request, slot.reuse(&repo))
    };
    let preview = if let Some(cached) = cached {
        cached
    } else {
        let (revision, snapshot) = tokio::select! {
            biased;
            _ = cancelled => return Err(STALE),
            result = github::download(&repo, None, index > 0) => match result {
                // No usable skills is a valid result, distinct from a network failure.
                Err(err) if err.0 == archive::EMPTY.0 => return Ok(serde_json::Value::Null),
                other => other?,
            },
        };
        Preview {
            ticket: uuid::Uuid::new_v4().to_string(),
            repo,
            revision,
            snapshot,
        }
    };
    let reply = serde_json::to_value(&preview).map_err(|_| STORAGE)?;
    library.0.lock().map_err(|_| STORAGE)?[index].publish(request, preview)?;
    Ok(reply)
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    fs::File::create_new(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|_| STORAGE)
}

fn stage_skill(
    staging: &Path,
    item: &archive::Candidate,
    snapshot: &archive::Snapshot,
) -> Result<()> {
    let dir = staging.join(&item.name);
    fs::create_dir(&dir).map_err(|_| STORAGE)?;
    write_new(&dir.join("SKILL.md"), item.text.as_bytes())?;
    let source = item.path.strip_suffix("SKILL.md").ok_or(STALE)?;
    for file in &item.files {
        let resource = snapshot
            .resources
            .get(&format!("{source}{file}"))
            .ok_or(STALE)?;
        let target = dir.join(file);
        fs::create_dir_all(target.parent().ok_or(STORAGE)?).map_err(|_| STORAGE)?;
        write_new(&target, resource)?;
    }
    Ok(())
}

fn install(data: &Path, preview: &Preview, paths: &[String]) -> Result<()> {
    let snapshot = &preview.snapshot;
    let base = root(data, true)?.ok_or(STORAGE)?;
    let dest = base.join(key(&preview.repo));
    let mut packs = installed(data)?;
    let mut names: HashSet<_> = packs
        .iter()
        .flat_map(|p| &p.skills)
        .map(|s| s.name.to_lowercase())
        .collect();
    let existing = packs
        .iter()
        .position(|p| p.repo == preview.repo)
        .map(|index| packs.swap_remove(index));
    if existing.is_none() && fs::symlink_metadata(&dest).is_ok() {
        return Err(CONFLICT);
    }
    if paths.is_empty() || paths.len() > snapshot.candidates.len() {
        return Err(STALE);
    }
    // Outside discovery until all selected files are ready, on the same volume.
    let temp = tempfile::tempdir_in(data).map_err(|_| STORAGE)?;
    let mut skills = Vec::new();
    for path in paths {
        let item = snapshot
            .candidates
            .iter()
            .find(|c| c.path == *path)
            .ok_or(STALE)?;
        if !names.insert(item.name.to_lowercase())
            || fs::symlink_metadata(dest.join(&item.name)).is_ok()
        {
            return Err(CONFLICT);
        }
        stage_skill(temp.path(), item, snapshot)?;
        skills.push(Entry {
            name: item.name.clone(),
            description: item.description.clone(),
            hash: digest(&item.text),
            commit: preview.revision.clone(),
            files: item.files.clone(),
        });
    }
    let mut pack = existing.unwrap_or_else(|| Pack {
        repo: preview.repo.clone(),
        revision: String::new(),
        skills: Vec::new(),
    });
    let old_len = pack.skills.len();
    // A reinstall of another selection from the same commit is also a new pack.
    pack.revision = uuid::Uuid::new_v4().to_string();
    pack.skills.extend(skills);
    let manifest = serde_json::to_vec(&pack).map_err(|_| STORAGE)?;
    if manifest.len() > 2 * 1024 * 1024 {
        return Err(STORAGE);
    }
    write_new(&temp.path().join("pult.json"), &manifest)?;
    if old_len == 0 {
        return fs::rename(temp.path(), dest).map_err(|_| STORAGE);
    }
    append(temp.path(), &dest, &pack.skills[old_len..])
}

// Keep existing skill paths stable, including profile-specific disabled flags.
// The manifest is committed last. On failure roll back only this installation.
fn append(staging: &Path, dest: &Path, entries: &[Entry]) -> Result<()> {
    plain(dest, true)?;
    let mut moved = Vec::new();
    let mut publish = || -> std::io::Result<()> {
        for entry in entries {
            let from = staging.join(&entry.name);
            let to = dest.join(&entry.name);
            if to.try_exists()? || fs::symlink_metadata(&to).is_ok() {
                return Err(std::io::ErrorKind::AlreadyExists.into());
            }
            fs::rename(&from, &to)?;
            moved.push((from, to));
        }
        fs::rename(staging.join("pult.json"), dest.join("pult.json"))
    };
    if publish().is_err() {
        for (from, to) in moved.into_iter().rev() {
            let _ = fs::rename(to, from);
        }
        return Err(STORAGE);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn install_skills(
    state: State<'_, Store>,
    library: State<'_, Library>,
    ticket: String,
    paths: Vec<String>,
) -> Result<()> {
    let _activity = state.activity(false)?;
    let slots = library.0.lock().map_err(|_| STORAGE)?;
    let snapshot = slots
        .iter()
        .find_map(|s| s.selection(&ticket).ok())
        .ok_or(STALE)?;
    install(data(&state)?, snapshot, &paths)
}

#[tauri::command]
pub(crate) async fn remove_skills(
    state: State<'_, Store>,
    library: State<'_, Library>,
    repo: String,
    revision: String,
) -> Result<()> {
    let _activity = state.activity(false)?;
    let _lock = library.0.lock().map_err(|_| STORAGE)?;
    uninstall(data(&state)?, &repo, &revision)
}

fn uninstall(data: &Path, repo: &str, revision: &str) -> Result<()> {
    let dir = root(data, false)?
        .ok_or(STALE)?
        .join(key(&package_id(repo)?));
    let current = read_pack(&dir)?;
    if current.repo != repo || current.revision != revision {
        return Err(STALE);
    }
    let retired = tempfile::tempdir_in(data).map_err(|_| STORAGE)?;
    fs::rename(dir, retired.path().join("pack")).map_err(|_| STORAGE)?;
    retired.close().map_err(|_| STORAGE)
}

// Ollama has no native skill protocol. Only the current input can select a
// document. Do not scan project notes, previous answers or assistant prompts.
pub(crate) fn local_context(data: &Path, text: &str) -> Result<String> {
    let names = mentions(text);
    if names.is_empty() {
        return Ok(String::new());
    }
    let packs = installed(data)?;
    let mut context = String::new();
    for name in names {
        let mut matches = packs
            .iter()
            .flat_map(|p| p.skills.iter().map(move |s| (p, s)))
            .filter(|(_, s)| s.name == name);
        let Some((pack, skill)) = matches.next() else {
            continue;
        };
        if matches.next().is_some() {
            return Err(CONFLICT);
        }
        let folder = root(data, false)?.ok_or(STORAGE)?.join(key(&pack.repo));
        plain(&folder, true)?;
        let dir = folder.join(&skill.name);
        plain(&dir, true)?;
        let body = read_text(&dir.join("SKILL.md"), archive::MAX_TEXT)?;
        if digest(&body) != skill.hash {
            return Err(STORAGE);
        }
        if context.len() + body.len() > 96 * 1024 {
            return Err(Failure(
                "Слишком большой объём навыков для Ollama. Выберите меньше навыков.",
            ));
        }
        context.push_str(&format!(
            "User-selected skill ${name} (text only, no tools):\n{body}\n\n"
        ));
    }
    if !context.is_empty() {
        context.push_str("User request:\n");
    }
    Ok(context)
}

#[cfg(test)]
pub(crate) mod tests;
