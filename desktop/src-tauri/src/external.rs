//! Save completed exchanges only. No network, provider login, session or approval
//! is created by importing a Web reply or appending a local Ollama answer.
use crate::{
    chat::Runtime,
    domain::{Failure, Result, Snapshot},
    storage::{now_millis, Store},
};
use rusqlite::{params, TransactionBehavior};
use serde::Deserialize;
use tauri::State;

const INVALID: Failure = Failure("Проверьте источник, вопрос и ответ.");
const STALE: Failure =
    Failure("Чат или доступ к проекту изменились. Обновите чат и проверьте ответ.");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExternalTurn {
    chat: String,
    project: String,
    revision: i64,
    source: String,
    digest: Option<String>,
    text: String,
    answer: String,
}

impl ExternalTurn {
    fn model(&self) -> Result<Option<&str>> {
        if self.text.trim().is_empty()
            || self.text.contains('\0')
            || self.text.encode_utf16().count() > 32_000
            || self.answer.trim().is_empty()
            || self.answer.contains('\0')
            || self.answer.encode_utf16().count() > 131_072
        {
            return Err(INVALID);
        }
        if let Some(slot) = self.source.strip_prefix("web:") {
            return match slot.as_bytes() {
                [b'1'..=b'9'] if self.digest.is_none() => Ok(None),
                _ => Err(INVALID),
            };
        }
        if !self
            .digest
            .as_deref()
            .is_some_and(crate::ollama::valid_digest)
        {
            return Err(INVALID);
        }
        self.source
            .strip_prefix("ollama:")
            .filter(|name| crate::ollama::local_name(name))
            .map(Some)
            .ok_or(INVALID)
    }
}

impl Store {
    fn record_external(&self, request: &ExternalTurn) -> Result<Snapshot> {
        let model = request.model()?;
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Accept activity in unrelated chats, but never append to a changed
        // conversation. Web slots cannot prove membership in an allowlist.
        if tx.execute(
            "UPDATE workspace SET revision=revision+1 WHERE id=1 AND EXISTS (
                SELECT 1 FROM chats c JOIN projects p ON c.project=p.id
                WHERE c.id=?1 AND p.id=?2 AND c.archived=0
                AND ?3 BETWEEN max(c.modified,c.task_revision,p.policy) AND workspace.revision
                AND (?4 OR (p.restricted=0 AND NOT EXISTS (
                    SELECT 1 FROM context_blocks b WHERE b.project=p.id))))",
            params![
                request.chat,
                request.project,
                request.revision,
                model.is_some()
            ],
        )? != 1
        {
            return Err(STALE);
        }

        // v5 mandates a profiles FK with two possible provider tags. Use the
        // dormant archive class, never a Codex account. Only the source in
        // identity is presented to history readers. Keep backups compatible.
        tx.execute(
            "INSERT OR IGNORE INTO profiles(id,name,provider,enabled)
             VALUES ('external:history','','claude',0)",
            [],
        )?;
        let title = request
            .text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let now = now_millis();
        tx.execute(
            "UPDATE chats SET modified=(SELECT revision FROM workspace), updated=?2,
             title=CASE WHEN title='' THEN substr(?3,1,60) ELSE title END WHERE id=?1",
            params![request.chat, now, title],
        )?;
        tx.execute(
            "INSERT INTO turns(project,chat,profile,identity,text,answer,context,state,error,created,model)
             VALUES(?1,?2,'external:history',?3,?4,?5,'','done','',?6,?7)",
            params![request.project,request.chat,request.source,request.text,request.answer,now,model],
        )?;
        if let Some(digest) = &request.digest {
            tx.execute(
                "INSERT INTO ollama_turn_digests(turn,digest) VALUES(?1,?2)",
                params![tx.last_insert_rowid(), digest],
            )?;
        }
        let snapshot = self.snapshot(&tx)?;
        tx.commit()?;
        Ok(snapshot)
    }
}

#[tauri::command]
pub async fn record_external_turn(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: ExternalTurn,
) -> Result<Snapshot> {
    let _activity = state.activity(false)?;
    let (_registration, _) = runtime.register_chat(
        &request.chat,
        "external:history",
        &uuid::Uuid::new_v4().to_string(),
    )?;
    crate::worker(state, move |db| db.record_external(&request)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Change;

    fn entry(source: &str, revision: i64) -> ExternalTurn {
        ExternalTurn {
            project: "first".into(),
            chat: "first".into(),
            source: source.into(),
            digest: source.starts_with("ollama:").then(|| "a".repeat(64)),
            revision,
            text: "first   question".into(),
            answer: "reply".into(),
        }
    }

    fn store(dir: &tempfile::TempDir) -> Store {
        Store {
            file: dir.path().join("live.sqlite"),
            source: dir.path().join("empty"),
        }
    }

    #[test]
    fn external_history_is_ordered_and_keeps_cli_sessions_and_models() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        db.open().unwrap().execute_batch(
            "UPDATE chats SET model='codex-model', effort='low';
             INSERT INTO turns(project,chat,profile,identity,text,answer,context,state,error,created)
             VALUES('first','first','codex','user','question','answer','','done','',1);
             INSERT INTO profile_logins VALUES ('codex','user');
             INSERT INTO chat_sessions VALUES('first','codex','user','session',1);"
        ).unwrap();
        let web = entry("web:9", 0);
        let first = db.record_external(&web).unwrap();
        assert!(db.record_external(&web).is_err());
        let second = db
            .record_external(&entry("ollama:qwen:7b", first.revision))
            .unwrap();
        assert_eq!(second.profiles.len(), 1);
        assert_eq!(second.chats[0].turns, 3);
        assert_eq!(second.chats[0].recipient.as_ref().unwrap().id, "codex");
        assert_eq!(second.chats[0].title, "first question");
        assert_eq!(second.chats[0].model.as_deref(), Some("codex-model"));
        assert_eq!(second.projects[0].turns, 3);
        let rows = db.history("first").unwrap();
        assert_eq!(rows[0].cursor.as_deref(), Some("user"));
        assert_eq!(rows[1].profile, "web:9");
        assert!(rows[1].model.is_none());
        assert_eq!(rows[2].profile, "ollama:qwen:7b");
        assert_eq!(rows[2].model.as_deref(), Some("qwen:7b"));
        assert!(rows[..2].iter().all(|row| row.digest.is_none()));
        assert_eq!(rows[2].digest, Some("a".repeat(64)));
        assert!(rows[1..]
            .iter()
            .all(|row| row.cursor.is_none() && row.answer == "reply"));
        assert!(!crate::storage::permitted(
            &db.open().unwrap(),
            "first",
            "external:history",
            false
        )
        .unwrap());
    }

    #[test]
    fn digest_survives_reopen_and_restore_without_backfilling_legacy_turns() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        let tag = "ollama:qwen";
        let first = db.record_external(&entry(tag, 0)).unwrap();
        // Simulate an old database and an actual pre-digest backup.
        let conn = db.open().unwrap();
        conn.execute_batch("DROP TABLE ollama_turn_digests")
            .unwrap();
        db.write_copy(&conn).unwrap();
        drop(conn);
        let legacy = db.copies().unwrap().remove(0);
        let second = db.record_external(&entry(tag, first.revision)).unwrap();
        let mut updated = entry(tag, second.revision);
        updated.digest = Some("b".repeat(64));
        let third = db.record_external(&updated).unwrap();
        let reopened = store(&dir);
        let expected = vec![None, Some("a".repeat(64)), Some("b".repeat(64))];
        let digests = || {
            reopened
                .history("first")
                .unwrap()
                .into_iter()
                .map(|row| row.digest)
                .collect::<Vec<_>>()
        };
        assert_eq!(digests(), expected);
        let copy = reopened
            .backup()
            .unwrap()
            .into_iter()
            .find(|c| c.id != legacy.id)
            .unwrap();
        reopened.restore(&legacy.id, third.revision).unwrap();
        assert_eq!(digests(), vec![None]);
        reopened
            .restore(&copy.id, reopened.workspace().unwrap().revision)
            .unwrap();
        assert_eq!(digests(), expected);
    }

    #[test]
    fn accepts_only_local_model_digests_on_new_ollama_answers() {
        let mut local = entry("ollama:qwen", 0);
        for digest in [
            None,
            Some(String::new()),
            Some("x".repeat(64)),
            Some("a".repeat(63)),
        ] {
            local.digest = digest;
            assert!(local.model().is_err());
        }
        let mut web = entry("web:1", 0);
        web.digest = Some("a".repeat(64));
        assert!(web.model().is_err());
    }

    #[test]
    fn backup_restores_external_turns_without_creating_an_account() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        let first = db.record_external(&entry("web:2", 0)).unwrap();
        let copy = db.backup().unwrap().remove(0);
        let second = db
            .record_external(&entry("ollama:local", first.revision))
            .unwrap();
        db.restore(&copy.id, second.revision).unwrap();
        let state = db.workspace().unwrap();
        assert_eq!(state.profiles.len(), 1);
        assert_eq!(state.profiles[0].id, "codex");
        let rows = db.history("first").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].profile, "web:2");
        assert!(rows[0].cursor.is_none());
    }

    #[test]
    fn rejects_wrong_project_stale_or_archived_chats_and_restricted_web() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(&dir);
        let mut wrong = entry("web:1", 0);
        wrong.project = "other".into();
        assert!(db.record_external(&wrong).is_err());
        let policy = db
            .apply(
                0,
                Change::Access {
                    project: "first".into(),
                    restricted: true,
                    allowed: vec![],
                    blocked: vec![],
                },
            )
            .unwrap();
        assert!(db
            .record_external(&entry("web:1", policy.revision))
            .is_err());
        assert!(db.record_external(&entry("ollama:m", 0)).is_err());
        let blocked = db
            .apply(
                policy.revision,
                Change::Access {
                    project: "first".into(),
                    restricted: false,
                    allowed: vec![],
                    blocked: vec!["codex".into()],
                },
            )
            .unwrap();
        assert!(db
            .record_external(&entry("web:2", blocked.revision))
            .is_err());
        let saved = db
            .record_external(&entry("ollama:m", blocked.revision))
            .unwrap();
        let archived = db
            .apply(
                saved.revision,
                Change::ArchiveChat {
                    id: "first".into(),
                    archived: true,
                },
            )
            .unwrap();
        assert!(db
            .record_external(&entry("ollama:m", archived.revision))
            .is_err());
        assert_eq!(db.history("first").unwrap().len(), 1);
    }

    #[test]
    fn rejects_forged_sources_and_blank_or_oversized_turns() {
        for source in [
            "codex",
            "web:0",
            "web:10",
            "web:01",
            "ollama:",
            "ollama:q cloud",
            "ollama:a\n",
        ] {
            assert!(entry(source, 0).model().is_err());
        }
        let mut r = entry("web:1", 0);
        r.text = "🚀".repeat(16_001);
        assert!(r.model().is_err());
        r.text = "text".into();
        r.answer = " ".into();
        assert!(r.model().is_err());
        r.answer = "a".repeat(131_073);
        assert!(r.model().is_err());
    }
}
