//! Diff the exact buffers accepted by project_write and project_delete.
//! Only counts and a random handle enter the history. No paths or reads on demand.
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, sync::Mutex};

const PREVIEWS: usize = 64;
const BYTES: usize = 64 * 1024;
static CACHE: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Change {
    pub id: String,
    pub added: usize,
    pub removed: usize,
    pub truncated: bool,
}

impl Change {
    pub fn capture(old: &str, new: &str) -> Option<Self> {
        if old == new {
            return None;
        }
        let mut patch =
            git2::Patch::from_buffers(old.as_bytes(), None, new.as_bytes(), None, None).ok()?;
        let (_, added, removed) = patch.line_stats().ok()?;
        let buffer = patch.to_buf().ok()?;
        let text = std::str::from_utf8(&buffer).ok()?;
        let hunks = &text[text.find("@@ ")?..];
        let mut end = hunks
            .match_indices('\n')
            .nth(599)
            .map_or(hunks.len(), |(pos, _)| pos + 1)
            .min(BYTES);
        while !hunks.is_char_boundary(end) {
            end -= 1;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut cache = CACHE.lock().ok()?;
        if cache.len() >= PREVIEWS {
            cache.pop_front();
        }
        cache.push_back((id.clone(), hunks[..end].to_owned()));
        Some(Self {
            id,
            added,
            removed,
            truncated: end < hunks.len(),
        })
    }
}

pub(crate) fn receive(id: String, patch: String) {
    if patch.len() > BYTES || uuid::Uuid::parse_str(&id).is_err() {
        return;
    }
    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() >= PREVIEWS {
            cache.pop_front();
        }
        cache.push_back((id, patch));
    }
}

#[tauri::command]
pub(crate) fn preview_change(id: String) -> Option<String> {
    CACHE
        .lock()
        .ok()?
        .iter()
        .find(|(key, _)| key == &id)
        .map(|(_, text)| text.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_local_buffers_without_persisting_the_source() {
        let change = Change::capture("keep\nold line\n", "keep\nnew line\nother\n").unwrap();
        assert_eq!((change.added, change.removed), (2, 1));
        assert!(!serde_json::json!(&change).to_string().contains("line"));
        let text = preview_change(change.id).unwrap();
        assert!(text.starts_with("@@ "));
        assert!(text.contains("-old line\n+new line"));
        assert!(preview_change("unknown".into()).is_none());
        assert!(Change::capture("same", "same").is_none());
        let long = Change::capture("", &"🙂".repeat(20_000)).unwrap();
        assert!(long.truncated);
        assert!(preview_change(long.id).unwrap().len() <= BYTES);
    }
}
