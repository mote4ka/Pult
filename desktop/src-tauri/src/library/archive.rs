//! Parse GitHub snapshots in memory. Never unpack a repository into a CLI search path.
use super::{component, Failure, Result};
use flate2::read::GzDecoder;
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::io::Read;

pub(super) const EMPTY: Failure = Failure("В репозитории нет поддерживаемых файлов SKILL.md.");
const INVALID: Failure = Failure("Недопустимый архив навыков или превышен лимит размера.");
const MIB: usize = 1024 * 1024;
pub(super) const MAX_TEXT: usize = 128 * 1024;

#[derive(Serialize)]
pub(super) struct Candidate {
    pub name: String,
    pub description: String,
    pub path: String,
    pub text: String,
    pub files: Vec<String>,
}

#[derive(Serialize)]
pub(super) struct Snapshot {
    pub candidates: Vec<Candidate>,
    pub skipped: usize,
    #[serde(skip)]
    pub resources: BTreeMap<String, Vec<u8>>,
}

// Restrict every path component even on Unix. Reject Windows aliases, alternate
// data streams, drive letters and hidden control directories on all platforms.
pub(super) fn safe(path: &str) -> bool {
    let rest = [
        ".agents/",
        ".claude/",
        ".codex/",
        "skills/.curated/",
        "skills/.experimental/",
    ]
    .iter()
    .find_map(|p| path.strip_prefix(p))
    .unwrap_or(path);
    path.len() <= 240 && rest.split('/').all(component)
}

pub(super) fn resource(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    parts.iter().any(|s| {
        matches!(
            *s,
            "reference" | "references" | "assets" | "scripts" | "templates" | "data"
        )
    }) || path.ends_with(".md")
        || path.ends_with("agents/openai.yaml")
}

pub(super) fn sibling(root: &str, file: &str) -> bool {
    if file
        .rsplit('/')
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("SKILL.md"))
    {
        return false;
    }
    file.strip_prefix(root).is_some_and(|p| {
        if let Some((folder, _)) = p.split_once('/') {
            p == "agents/openai.yaml"
                || matches!(
                    folder,
                    "reference" | "references" | "assets" | "scripts" | "templates" | "data"
                )
        } else {
            p.ends_with(".md")
        }
    })
}

// Only extract the two top-level display fields. Preserve the actual file for
// Codex's YAML parser, including multiline descriptions and optional metadata.
pub(super) fn fields(text: &str) -> Option<(String, String)> {
    let mut lines = text.lines();
    if lines.next()?.trim_end() != "---" || text.contains('\0') {
        return None;
    }
    let mut name = None;
    let mut description = None;
    let mut multiline = false;
    for line in lines.by_ref() {
        if line.trim_end() == "---" {
            let name: &str = name?;
            let description: String = description?;
            // A skill directory and the pack manifest share a parent.
            return (component(name)
                && !name.eq_ignore_ascii_case("pult.json")
                && name.len() <= 64
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || "-_.".contains(c))
                && !description.trim().is_empty()
                && lines.any(|l| !l.trim().is_empty()))
            .then(|| (name.into(), description.chars().take(1024).collect()));
        }
        if line.starts_with(char::is_whitespace) && multiline {
            if let Some(value) = &mut description {
                if !value.is_empty() {
                    value.push(' ');
                }
                value.push_str(line.trim());
            }
            continue;
        }
        multiline = false;
        let scalar = |s: &str| s.trim().trim_matches(['"', '\'']).trim().to_owned();
        if let Some(raw) = line.strip_prefix("name:") {
            if name.is_some() {
                return None;
            }
            name = Some(raw.trim().trim_matches(['"', '\'']));
        } else if let Some(raw) = line.strip_prefix("description:") {
            if description.is_some() {
                return None;
            }
            multiline = raw.trim().is_empty() || raw.trim().starts_with(['>', '|']);
            description = Some(if multiline {
                String::new()
            } else {
                scalar(raw)
            });
        }
    }
    None
}

pub(super) fn parse(bytes: &[u8]) -> Result<Snapshot> {
    parse_limited(bytes, (64 * MIB) as u64)
}

pub(super) fn parse_limited(bytes: &[u8], limit: u64) -> Result<Snapshot> {
    let mut decoder = GzDecoder::new(bytes).take(limit);
    let parsed = read_archive(&mut decoder);
    if decoder.limit() == 0 {
        return Err(super::github::LARGE);
    }
    parsed
}

fn read_archive(mut decoder: impl Read) -> Result<Snapshot> {
    let mut archive = tar::Archive::new(&mut decoder);
    let mut files = Vec::new();
    let mut skipped = 0;
    let mut total = 0;
    for (i, entry) in archive.entries().map_err(|_| INVALID)?.enumerate() {
        if i >= 15000 {
            return Err(INVALID);
        }
        let mut entry = entry.map_err(|_| INVALID)?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let raw = entry.path_bytes();
        let Some((_, path)) = std::str::from_utf8(&raw)
            .ok()
            .and_then(|s| s.split_once('/'))
        else {
            continue;
        };
        let filename = path.rsplit('/').next().unwrap_or_default();
        let skill = filename == "SKILL.md";
        if !skill && filename.eq_ignore_ascii_case("SKILL.md") {
            skipped += 1;
            continue;
        }
        if !safe(path) || entry.size() > (2 * MIB) as u64 {
            skipped += usize::from(skill);
            continue;
        }
        if !skill && !resource(path) {
            continue;
        }
        let path = path.to_owned();
        total += entry.size() as usize;
        if total > 24 * MIB {
            return Err(super::github::LARGE);
        }
        let mut content = Vec::new();
        entry.read_to_end(&mut content).map_err(|_| INVALID)?;
        files.push((path, content));
    }
    // Consume the trailer to check the gzip checksum and reject truncated data.
    std::io::copy(&mut decoder, &mut std::io::sink()).map_err(|_| INVALID)?;
    from_files(files, skipped)
}

pub(super) fn from_files(files: Vec<(String, Vec<u8>)>, mut skipped: usize) -> Result<Snapshot> {
    let mut resources = BTreeMap::new();
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    let mut text_size = 0;
    let mut total = 0;
    for (path, content) in files {
        total += content.len();
        if !safe(&path)
            || !seen.insert(path.to_lowercase())
            || content.len() > 2 * MIB
            || total > 24 * MIB
        {
            return Err(INVALID);
        }
        if path.rsplit('/').next() != Some("SKILL.md") {
            resources.insert(path, content);
            continue;
        }
        let text = String::from_utf8(content).unwrap_or_default();
        let Some((name, description)) =
            fields(text.trim_start_matches('\u{feff}')).filter(|_| text.len() <= MAX_TEXT)
        else {
            skipped += 1;
            continue;
        };
        text_size += text.len();
        if candidates.len() >= 256 || text_size > 4 * MIB {
            return Err(super::github::LARGE);
        }
        candidates.push(Candidate {
            name,
            description,
            path,
            text,
            files: Vec::new(),
        });
    }
    if candidates.is_empty() {
        return Err(EMPTY);
    }
    let mut used = HashSet::new();
    let mut expanded = 0;
    for skill in &mut candidates {
        let root = skill.path.strip_suffix("SKILL.md").ok_or(INVALID)?;
        for (path, content) in resources
            .range(root.to_owned()..)
            .take_while(|(p, _)| p.starts_with(root))
        {
            if sibling(root, path) {
                expanded += content.len();
                if expanded > 32 * MIB || skill.files.len() >= 512 {
                    return Err(INVALID);
                }
                used.insert(path.clone());
                skill.files.push(path[root.len()..].to_string());
            }
        }
    }
    // Do not charge unrelated website assets or mirrors to the preview budget.
    resources.retain(|path, _| used.contains(path));
    candidates.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Snapshot {
        candidates,
        skipped,
        resources,
    })
}
