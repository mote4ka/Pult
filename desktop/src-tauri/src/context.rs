use crate::{
    domain::{Failure, Result},
    providers::digest,
    storage::{permitted, Store},
};
use rusqlite::{params, Connection};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::State;

// UTF-16 code units, matching JS string length in the review dialog.
pub(crate) const MAX_SHARED_CHARS: usize = 512_000;

const REVIEW: Failure =
    Failure("Контекст изменился. Откройте «Контекст» и проверьте текст и получателя ещё раз.");

#[derive(Deserialize, serde::Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Review {
    pub project: String,
    pub chat: String,
    pub profile: String,
    pub identity: String,
    pub version: String,
    pub fresh: bool,
    pub context: String,
    #[serde(default)]
    pub memory: Option<crate::memory::Selection>,
    #[serde(default)]
    pub shared: Vec<crate::context_log::Source>,
    pub revision: i64,
    pub stamp: Option<String>,
}

impl Review {
    pub fn check(&self, db: &Connection) -> Result<()> {
        self.check_review(db, None)
    }

    fn check_review(&self, db: &Connection, text: Option<&str>) -> Result<()> {
        if let Some(memory) = &self.memory {
            memory.verify_handoff(db, &self.project, text)?;
        }
        let allowed = permitted(db, &self.project, &self.profile, true)?;
        let current = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chats c JOIN projects p ON c.project=p.id
             WHERE c.id=?1 AND p.id=?2 AND c.archived=0 AND
               ?3 BETWEEN max(p.policy,c.task_revision,c.modified) AND (SELECT revision FROM workspace)
               AND (p.folder IS NOT NULL)=?4
               AND NOT EXISTS(SELECT 1 FROM context_blocks WHERE project=p.id AND profile=?5)
               AND NOT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?5 AND identity<>?6))",
            params![self.chat, self.project, self.revision, self.stamp.is_some(), self.profile, self.identity],
            |r| r.get::<_, bool>(0),
        )?;
        if !allowed || !current {
            return Err(REVIEW);
        }
        Ok(())
    }
}

type Grants = HashMap<String, (String, Review)>;
#[derive(Default, Clone)]
pub struct Approvals(Arc<Mutex<Grants>>);
impl Approvals {
    pub(crate) fn issue(&self, db: &Store, mut review: Review) -> Result<String> {
        if review.context.trim().is_empty()
            || review.context.encode_utf16().count() > MAX_SHARED_CHARS
            || review.identity.is_empty()
            || review.version.is_empty()
        {
            return Err(REVIEW);
        }
        let connection = db.open()?;
        review.check_review(&connection, Some(&review.context))?;
        // Bind the receipt to this one-time approval. Source IDs describe
        // reviewed text only and never fetch additional content for the model.
        if !review.shared.is_empty() {
            let mut query = connection.prepare(
                "SELECT EXISTS(SELECT 1 FROM turns WHERE id=?1 AND chat=?2
                 AND state IN ('done','failed','stopped'))",
            )?;
            let mut previous = 0;
            for source in &review.shared {
                if source.id <= previous
                    || !query.query_row(params![source.id, review.chat], |r| r.get::<_, bool>(0))?
                {
                    return Err(REVIEW);
                }
                previous = source.id;
            }
        }
        if let Some(stamp) = &review.stamp {
            db.verify_repository(&review.project, stamp)?;
        }
        let token = uuid::Uuid::new_v4().to_string();
        review.context = digest(&review.context);
        self.0
            .lock()
            .map_err(|_| REVIEW)?
            .insert(review.chat.clone(), (token.clone(), review));
        Ok(token)
    }

    pub fn revoke(&self, project: &str) -> Result<()> {
        self.0
            .lock()
            .map_err(|_| REVIEW)?
            .retain(|_, (_, review)| review.project != project);
        Ok(())
    }

    pub fn take(&self, chat: &str, token: &str) -> Result<Review> {
        let mut approvals = self.0.lock().map_err(|_| REVIEW)?;
        if approvals.get(chat).is_none_or(|(key, _)| key != token) {
            return Err(REVIEW);
        }
        Ok(approvals.remove(chat).ok_or(REVIEW)?.1)
    }
}

#[tauri::command]
pub async fn approve_context(
    state: State<'_, Store>,
    approvals: State<'_, Approvals>,
    review: Review,
) -> Result<String> {
    let store = state.inner().clone();
    let grants = approvals.inner().clone();
    tauri::async_runtime::spawn_blocking(move || grants.issue(&store, review))
        .await
        .map_err(|_| REVIEW)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{Change, Task};
    #[test]
    fn approval_expires_on_use_reassignment_task_edits_and_permission_changes() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let tokens = Approvals::default();
        let review = || Review {
            project: "first".into(),
            chat: "first".into(),
            profile: "codex".into(),
            identity: "A".into(),
            version: "1".into(),
            fresh: false,
            context: "confirmed".into(),
            memory: None,
            shared: vec![],
            revision: 0,
            stamp: None,
        };
        let mut large = review();
        large.context = "🙂".repeat(MAX_SHARED_CHARS / 2);
        assert!(tokens.issue(&db, large).is_ok());
        let mut oversized = review();
        oversized.context = "x".repeat(MAX_SHARED_CHARS + 1);
        assert!(tokens.issue(&db, oversized).is_err());
        let mut invalid = review();
        invalid.shared.push(crate::context_log::Source {
            id: 99,
            shortened: false,
        });
        assert!(tokens.issue(&db, invalid).is_err());
        let first = tokens.issue(&db, review()).unwrap();
        assert!(tokens.take("other", &first).is_err());
        let approved = tokens.take("first", &first).unwrap();
        assert!(tokens.take("first", &first).is_err());
        let second = tokens.issue(&db, review()).unwrap();
        tokens.revoke("first").unwrap();
        assert!(tokens.take("first", &second).is_err());
        db.apply(
            0,
            Change::TaskCard {
                id: "first".into(),
                task: Task {
                    goal: "goal".into(),
                    decisions: "".into(),
                    next: "".into(),
                },
            },
        )
        .unwrap();
        assert!(approved.check(&db.open().unwrap()).is_err());
        assert_eq!(db.workspace().unwrap().chats[0].task.goal, "goal");
        db.apply(
            1,
            Change::Access {
                project: "first".into(),
                allowed: vec![],
                restricted: false,
                blocked: vec!["codex".into()],
            },
        )
        .unwrap();
        assert!(permitted(&db.open().unwrap(), "first", "codex", true).unwrap());
        assert!(tokens
            .issue(
                &db,
                Review {
                    revision: 2,
                    ..review()
                }
            )
            .is_err());
    }
}
