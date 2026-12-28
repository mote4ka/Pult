//! Profiles already use the same search root. Repair only missing entries,
//! never copy into profile homes or change a profile's enabled flags.
use super::*;

fn missing(folder: &Path, entry: &Entry) -> Result<bool> {
    let dir = folder.join(&entry.name);
    if absent(&dir)? {
        return Ok(true);
    }
    plain(&dir, true)?;
    let path = dir.join("SKILL.md");
    if absent(&path)? {
        return Ok(true);
    }
    if digest(&read_text(&path, archive::MAX_TEXT)?) != entry.hash {
        return Err(STORAGE);
    }
    for file in &entry.files {
        if resource_missing(&dir, file, false)? {
            return Ok(true);
        }
    }
    Ok(false)
}

// Validate every component before descending. Existing resources may have
// local edits and are never overwritten, even during a repair.
fn resource_missing(dir: &Path, file: &str, create_parents: bool) -> Result<bool> {
    let mut path = dir.to_owned();
    let mut parts = file.split('/').peekable();
    while let Some(part) = parts.next() {
        if !component(part) {
            return Err(STORAGE);
        }
        path.push(part);
        let folder = parts.peek().is_some();
        if absent(&path)? {
            if !folder || !create_parents {
                return Ok(true);
            }
            fs::create_dir(&path).map_err(|_| STORAGE)?;
        }
        plain(&path, folder)?;
    }
    Ok(false)
}

fn absent(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(STORAGE),
    }
}

fn restore(
    data: &Path,
    expected: &Pack,
    commit: &str,
    snapshot: &archive::Snapshot,
) -> Result<usize> {
    let folder = root(data, false)?.ok_or(STALE)?.join(key(&expected.repo));
    let current = read_pack(&folder)?;
    if current.revision != expected.revision {
        return Err(STALE);
    }
    let mut count = 0;
    let mut problem = None;
    for skill in current.skills.iter().filter(|s| s.commit == commit) {
        match missing(&folder, skill) {
            Ok(true) => {}
            Ok(false) => continue,
            Err(e) => {
                problem = Some(e);
                continue;
            }
        }
        let mut matches = snapshot
            .candidates
            .iter()
            .filter(|item| item.name == skill.name && digest(&item.text) == skill.hash);
        let item = matches.next().ok_or(STALE)?;
        if matches.next().is_some() {
            return Err(CONFLICT);
        }
        let dir = folder.join(&skill.name);
        let temp = tempfile::tempdir_in(data).map_err(|_| STORAGE)?;
        stage_skill(temp.path(), item, snapshot)?;
        let staged = temp.path().join(&skill.name);
        if absent(&dir)? {
            fs::rename(staged, dir).map_err(|_| STORAGE)?;
        } else {
            plain(&dir, true)?;
            for file in item.files.iter().map(String::as_str).chain(["SKILL.md"]) {
                if resource_missing(&dir, file, true)? {
                    fs::hard_link(staged.join(file), dir.join(file)).map_err(|_| STORAGE)?;
                }
            }
        }
        count += 1;
    }
    problem.map_or(Ok(count), Err)
}

pub(crate) async fn repair(
    store: &Store,
    library: &Library,
) -> Result<(usize, Vec<(String, PathBuf)>)> {
    let data = data(store)?;
    let mut expected = Vec::new();
    let mut count = 0;
    let packs = {
        let _lock = library.0.lock().map_err(|_| STORAGE)?;
        installed(data)?
    };
    let mut problem = None;
    for pack in packs {
        let folder = root(data, false)?.ok_or(STALE)?.join(key(&pack.repo));
        let mut needed = HashSet::new();
        for entry in &pack.skills {
            match missing(&folder, entry) {
                Ok(true) => {
                    needed.insert(&entry.commit);
                }
                Ok(false) => {}
                Err(e) => {
                    problem = Some(e);
                    continue;
                }
            }
            expected.push((
                entry.name.clone(),
                folder.join(&entry.name).join("SKILL.md"),
            ));
        }
        if pack.repo.starts_with("_local/") && !needed.is_empty() {
            problem = Some(Failure(
                "В локальном наборе не хватает файлов. Переустановите его с диска.",
            ));
            continue;
        }
        for commit in needed {
            let snapshot = match github::download(&pack.repo, Some(commit), false).await {
                Ok((_, s)) => s,
                Err(e) => {
                    problem = Some(e);
                    continue;
                }
            };
            // A removal during the download must not bring a package back.
            let _lock = library.0.lock().map_err(|_| STORAGE)?;
            match restore(data, &pack, commit, &snapshot) {
                Ok(n) => count += n,
                Err(e) => problem = Some(e),
            }
        }
    }
    problem.map_or(Ok((count, expected)), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::{fixture, preview};

    #[test]
    fn restores_only_missing_entries_from_the_same_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        fixture(data);
        let pack = installed(data).unwrap().remove(0);
        let entry = &pack.skills[0];
        let folder = root(data, false).unwrap().unwrap().join(key(&pack.repo));
        let skill = folder.join(&entry.name);
        let file = skill.join("SKILL.md");
        let preview = preview();
        assert!(!missing(&folder, entry).unwrap());
        fs::rename(&skill, data.join("moved")).unwrap();
        assert!(missing(&folder, entry).unwrap());
        let fix = || restore(data, &pack, &entry.commit, &preview.snapshot);
        assert_eq!(fix().unwrap(), 1);
        assert_eq!(fix().unwrap(), 0);
        assert!(skill.join("references/test.md").is_file());
        fs::rename(&file, data.join("old.md")).unwrap();
        fs::write(skill.join("references/test.md"), "edited").unwrap();
        assert_eq!(fix().unwrap(), 1);
        assert_eq!(
            fs::read_to_string(skill.join("references/test.md")).unwrap(),
            "edited"
        );
        fs::rename(skill.join("scripts"), data.join("removed-scripts")).unwrap();
        assert_eq!(fix().unwrap(), 1);
        assert!(skill.join("scripts/tool.py").is_file());
        assert_eq!(
            fs::read_to_string(skill.join("references/test.md")).unwrap(),
            "edited"
        );
        fs::write(&file, "local edit").unwrap();
        assert!(fix().is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "local edit");
        uninstall(data, &pack.repo, &pack.revision).unwrap();
        assert!(fix().is_err());
        assert!(installed(data).unwrap().is_empty());
    }
}
