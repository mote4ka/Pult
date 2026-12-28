//! An extra user message belongs to exactly one already authenticated operation.
//! Only the owner of the Codex pipe may write it or acknowledge its delivery.
use super::{Runtime, Slot, Store, BUSY, STALE, UNAVAILABLE};
use crate::{
    attachments::{self, Attachment},
    domain::{Failure, Result},
    providers::Account,
    storage::permitted,
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::Value;
use tauri::State;
use tokio::sync::{mpsc, oneshot};

pub(crate) const UNCONFIRMED: Failure =
    Failure("Codex did not confirm the follow-up. Check the conversation before resending.");

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Message {
    chat: String,
    operation: String,
    profile: String,
    identity: String,
    text: String,
    #[serde(default, rename = "afterStep")]
    after_step: u32,
    #[serde(default)]
    attachments: Vec<Attachment>,
}

#[derive(Clone)]
pub(super) struct Route {
    identity: String,
    project: String,
    turn: Option<i64>,
    images: bool,
    sender: mpsc::Sender<FollowUp>,
}

impl Runtime {
    pub(super) fn listen(
        &self,
        request: &super::Request,
        account: &Account,
        turn: Option<i64>,
    ) -> Result<mpsc::Receiver<FollowUp>> {
        let mut active = self.active.lock().map_err(|_| BUSY)?;
        let running = active
            .get_mut(&Slot::Chat(request.chat.clone()))
            .ok_or(STALE)?;
        if running.operation != request.operation
            || running.profile != request.profile
            || account.identity != request.identity
            || running.input.is_some()
        {
            return Err(STALE);
        }
        let (sender, receiver) = mpsc::channel(1);
        running.input = Some(Route {
            identity: request.identity.clone(),
            project: request.project.clone(),
            turn,
            images: account
                .models
                .iter()
                .any(|m| m.id == request.generation.model && m.images),
            sender,
        });
        Ok(receiver)
    }

    fn destination(&self, message: &Message) -> Result<Route> {
        let active = self.active.lock().map_err(|_| BUSY)?;
        let running = active.get(&Slot::Chat(message.chat.clone())).ok_or(STALE)?;
        let route = running.input.as_ref().ok_or(STALE)?;
        if running.operation != message.operation
            || running.profile != message.profile
            || route.identity != message.identity
            || running.stop.is_none()
        {
            return Err(STALE);
        }
        Ok(route.clone())
    }
}

pub(crate) struct FollowUp {
    skills: Vec<Value>,
    message: Message,
    history: Option<(Store, i64)>,
    reply: oneshot::Sender<Result<()>>,
}

impl FollowUp {
    #[cfg(test)]
    pub(crate) fn simulated() -> (Self, oneshot::Receiver<Result<()>>) {
        let (reply, result) = oneshot::channel();
        let message = Message {
            chat: "test".into(),
            profile: "codex".into(),
            identity: "login".into(),
            operation: "test".into(),
            text: "Please reply only with PULT_OK.".into(),
            after_step: 0,
            attachments: vec![],
        };
        (
            Self {
                message,
                skills: Vec::new(),
                history: None,
                reply,
            },
            result,
        )
    }

    pub(crate) fn input(&self) -> Vec<Value> {
        let mut input = attachments::input(
            super::message_text(&self.message.text),
            &self.message.attachments,
        );
        input.extend_from_slice(&self.skills);
        input
    }

    pub(crate) fn resolve(self, accepted: bool) {
        let result = if !accepted {
            Err(UNCONFIRMED)
        } else if let Some((db, id)) = self.history {
            // The input has already reached Codex. Never send it again on a DB error.
            append(&db, id, &self.message)
                .map_err(|_| Failure("Codex received the follow-up, but Pult could not save it."))
        } else {
            // Native Codex history is managed by app-server.
            Ok(())
        };
        let _ = self.reply.send(result);
    }
}

// Keep the original question and confirmed additions together for history,
// copying and future reviewed handoffs. Do not copy document bodies into SQLite.
fn append(store: &Store, id: i64, message: &Message) -> Result<()> {
    let mut db = store.open()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.execute(
        "UPDATE turns SET text=CASE WHEN ?1='' THEN text WHEN text='' THEN ?1
         ELSE text || char(10) || char(10) || ?1 END
         WHERE id=?2 AND chat=?3 AND profile=?4 AND identity=?5
         AND EXISTS(SELECT 1 FROM operations WHERE id=?6 AND turn_id=?2)",
        params![
            message.text,
            id,
            message.chat,
            message.profile,
            message.identity,
            message.operation
        ],
    )? != 1
    {
        return Err(STALE);
    }
    if !message.attachments.is_empty() {
        let previous: Option<String> = tx
            .query_row(
                "SELECT previews FROM turn_attachments WHERE turn=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let mut files: Vec<Value> =
            serde_json::from_str(previous.as_deref().unwrap_or("[]")).map_err(|_| STALE)?;
        files.extend(
            message
                .attachments
                .iter()
                .map(|file| serde_json::json!(file.preview())),
        );
        tx.execute(
            "INSERT INTO turn_attachments(turn,previews) VALUES(?1,?2)
             ON CONFLICT(turn) DO UPDATE SET previews=excluded.previews",
            params![id, Value::Array(files).to_string()],
        )?;
    }
    crate::context_log::FollowUp {
        after: message.after_step,
        length: message.text.encode_utf16().count(),
        files: message.attachments.len(),
    }
    .record(&tx, id)?;
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn steer_turn(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    message: Message,
) -> Result<()> {
    if let Some(proxy) = runtime.workers.get(&message.operation)? {
        return proxy.call(super::background::Control::Steer(message)).await;
    }
    deliver(&state, &runtime, message).await
}

pub(super) async fn deliver(state: &Store, runtime: &Runtime, message: Message) -> Result<()> {
    let route = runtime.destination(&message)?;
    if (message.text.trim().is_empty() && message.attachments.is_empty())
        || message.text.encode_utf16().count() > 32000
    {
        return Err(Failure("Проверьте текст сообщения, контекст и получателя."));
    }
    attachments::validate(&message.attachments)?;
    if !route.images
        && message
            .attachments
            .iter()
            .any(|a| matches!(a, Attachment::Image { .. }))
    {
        return Err(attachments::NO_IMAGES);
    }
    let history = if let Some(id) = route.turn {
        if !permitted(&state.open()?, &route.project, &message.profile, true)? {
            return Err(UNAVAILABLE);
        }
        Some((state.clone(), id))
    } else {
        if !message.attachments.is_empty() || message.profile != "codex" {
            return Err(STALE);
        }
        state.config("codex")?;
        None
    };
    let names = crate::providers::skills::mentions(&message.text);
    let skills = if history.is_some() && !names.is_empty() {
        let config = state.login_config(&route.project, &message.profile)?;
        crate::providers::skills::follow_up(&config, &names).await?
    } else {
        Vec::new()
    };
    let (reply, result) = oneshot::channel();
    route
        .sender
        .try_send(FollowUp {
            skills,
            message,
            history,
            reply,
        })
        .map_err(|_| UNCONFIRMED)?;
    result.await.map_err(|_| UNCONFIRMED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_accepted_messages_on_the_original_operation_extend_the_turn() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("empty"),
        };
        let request = super::super::tests::request();
        let id = db.begin(&request).unwrap();
        let runtime = Runtime::default();
        let (_registration, _stop) = runtime
            .register_chat(&request.chat, &request.profile, &request.operation)
            .unwrap();
        let account = Account {
            identity: request.identity.clone(),
            ..Default::default()
        };
        let mut inbox = runtime.listen(&request, &account, Some(id)).unwrap();
        let message = || Message {
            chat: request.chat.clone(),
            profile: request.profile.clone(),
            operation: request.operation.clone(),
            identity: request.identity.clone(),
            text: "new detail".into(),
            after_step: 2,
            attachments: vec![Attachment::Document {
                name: "notes.txt".into(),
                text: "private body".into(),
            }],
        };
        let mut other = message();
        other.operation = "other".into();
        assert!(runtime.destination(&other).is_err());
        other = message();
        other.identity = "other".into();
        assert!(runtime.destination(&other).is_err());
        other = message();
        other.chat = "other".into();
        assert!(runtime.destination(&other).is_err());

        for accepted in [false, true] {
            let (reply, result) = oneshot::channel();
            let route = runtime.destination(&message()).unwrap();
            assert!(route
                .sender
                .try_send(FollowUp {
                    message: message(),
                    skills: Vec::new(),
                    history: Some((db.clone(), id)),
                    reply,
                })
                .is_ok());
            inbox.recv().await.unwrap().resolve(accepted);
            assert_eq!(result.await.unwrap().is_ok(), accepted);
        }
        let history = db.history(&request.chat).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].text, "hello\n\nnew detail");
        assert_eq!(history[0].attachments.len(), 1);
        let marks = &history[0].timeline.as_ref().unwrap().follow_ups;
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].after, 2);
        assert_eq!(marks[0].length, 10);
        assert_eq!(marks[0].files, 1);
        assert!(!serde_json::json!(history)
            .to_string()
            .contains("private body"));
        let progress = crate::providers::Progress {
            step_offset: 1,
            steps: vec![crate::providers::Step::Note("Before".into())],
            ..Default::default()
        };
        db.complete(id, &Err(super::super::STOP), &progress, 200)
            .unwrap();
        let turn = db.history(&request.chat).unwrap().remove(0);
        let timeline = turn.timeline.unwrap();
        assert_eq!(timeline.step_offset, 1);
        assert_eq!(timeline.follow_ups[0].after, 2);
        assert!(db.workspace().unwrap().chats[0].interrupted);
        runtime.cancel(&request.operation).unwrap();
        assert!(runtime.destination(&message()).is_err());
    }
}
