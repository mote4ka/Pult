use super::*;
use serde_json::{json, Value};

pub(super) fn fixture() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("desktop.sqlite"),
        source: dir.path().join("old.sqlite"),
    };
    store.workspace().unwrap();
    update(&store, |c, _| {
        c.active = true;
        c.rotate();
        c.owner = Some(123);
        c.scope = id();
        c.access.projects.push("first".into());
        c.notices.push("done".into());
        Ok(())
    })
    .unwrap();
    (dir, store)
}

fn msg(seq: i64, text: &str) -> Value {
    json!({"update_id":seq,"message":{"date":now(),"text":text,"chat":{"type":"private","id":123},"from":{"id":123,"is_bot":false}}})
}

#[test]
fn rejects_impersonation_forwarded_and_replayed_updates() {
    let (_dir, store) = fixture();
    let c = read(&store).unwrap();
    for (i, (path, value)) in [
        ("/message/from/id", json!(456)),
        ("/message/chat/id", json!(-100)),
        ("/message/from/is_bot", json!(true)),
        ("/message/chat/type", json!("group")),
        ("/message/date", json!(now() - 360)),
        ("/message/date", json!(now() + 90)),
    ]
    .into_iter()
    .enumerate()
    {
        let mut bad = msg(i as i64 + 1, "hello");
        *bad.pointer_mut(path).unwrap() = value;
        assert!(api::claim(&store, &c.run, &bad).unwrap().is_none())
    }
    let mut fwd = msg(7, "hello");
    fwd["message"]["forward_origin"] = json!({});
    assert!(api::claim(&store, &c.run, &fwd).unwrap().is_none());
    assert!(api::claim(&store, &c.run, &msg(8, "hello"))
        .unwrap()
        .is_some());
    assert!(api::claim(&store, &c.run, &msg(8, "hello"))
        .unwrap()
        .is_none());
    apply(&store, Action::Stop).unwrap();
    assert!(api::claim(&store, &c.run, &msg(9, "hello"))
        .unwrap()
        .is_none());
}
#[test]
fn pairing_requires_one_time_code_and_local_confirmation() {
    let (_dir, store) = fixture();
    update(&store, |c, _| {
        c.owner = None;
        c.pair();
        Ok(())
    })
    .unwrap();
    let c = read(&store).unwrap();
    api::claim(&store, &c.run, &msg(1, "/start wrong")).unwrap();
    assert!(read(&store).unwrap().candidate.is_none());
    let code = format!("/start {}", c.code);
    assert!(api::claim(&store, &c.run, &msg(2, &code))
        .unwrap()
        .is_none());
    assert!(read(&store).unwrap().code.is_empty());
    assert!(api::claim(&store, &c.run, &msg(3, "hello"))
        .unwrap()
        .is_none());
    let confirm = |s: &str| {
        apply(
            &store,
            Action::Confirm {
                candidate: s.into(),
            },
        )
    };
    assert!(confirm("321").is_err());
    confirm("123").unwrap();
    assert!(confirm("123").is_err());
    assert!(api::claim(&store, &c.run, &msg(4, "hello"))
        .unwrap()
        .is_some());
    update(&store, |c, _| {
        c.owner = None;
        c.pair();
        c.expires = now() - 1;
        Ok(())
    })
    .unwrap();
    let expired = read(&store).unwrap();
    api::claim(
        &store,
        &expired.run,
        &msg(5, &format!("/start {}", expired.code)),
    )
    .unwrap();
    assert!(read(&store).unwrap().candidate.is_none());
}
#[tokio::test]
async fn owner_can_toggle_notices_but_never_self_grant_rights() {
    let (_dir, s) = fixture();
    let command = async |text: &str| commands::dispatch(&s, &read(&s).unwrap(), text).await;
    assert!(command("/history").await.is_err());
    assert!(command("/limits").await.unwrap().text.contains("Включите"));
    assert!(command("/alert_control").await.is_err());
    command("/alert_done").await.unwrap();
    assert!(!read(&s).unwrap().notice("done"));
    let key = &digest("first")[..12];
    command(&format!("/project_{key}")).await.unwrap();
    command(&format!("/chat_{key}")).await.unwrap();
    assert!(command("/history").await.is_err());
    assert!(command("text").await.unwrap().text.contains("выключена"));
    assert!(command("/stop").await.unwrap().text.contains("Нет"));
    let c = read(&s).unwrap();
    let mut grant = c.access.clone();
    grant.history = true;
    apply(
        &s,
        Action::Configure {
            scope: c.scope,
            access: grant,
            notices: vec![],
        },
    )
    .unwrap();
    assert!(command("/history").await.is_err());
    command(&format!("/chat_{key}")).await.unwrap();
    assert!(command("/history").await.unwrap().text.contains("нет"));
    before_restore(&s).unwrap();
    assert!(command("/history").await.is_err());
    assert!(command(&format!("/chat_{key}")).await.is_err());
}

#[test]
fn forget_removes_bot_access_and_pending_metadata() {
    let (_dir, store) = fixture();
    let marker = "synthetic credential";
    open(&store)
        .unwrap()
        .execute("UPDATE bridge SET sealed=?1", [marker.as_bytes()])
        .unwrap();
    assert!(!serde_json::to_string(&View::from(read(&store).unwrap()))
        .unwrap()
        .contains(marker));
    signal(&store, "first", "done", "op");
    apply(&store, Action::Forget).unwrap();
    assert!(!read(&store).unwrap().active);
    assert!(!open(&store)
        .unwrap()
        .prepare("SELECT 1 FROM bridge WHERE sealed IS NOT NULL UNION SELECT 1 FROM events")
        .unwrap()
        .exists([])
        .unwrap());
}

#[tokio::test(start_paused = true)]
async fn offline_bot_polling_delivery_and_stop_while_poll_is_pending() {
    use tokio::time::{timeout, Duration};
    let (_dir, store) = fixture();
    let mut client = api::Api::new("123456:example_only_aaaaaaaaaaaaaaa".into()).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    client.mock = Some(tx);
    let worker = store.clone();
    let run = read(&store).unwrap().run;
    let service = tokio::spawn(async move { service::serve(&worker, &run, &client).await });
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "getUpdates");
    assert_eq!(request["offset"], 0);
    let mut stranger = msg(1, "/status");
    stranger["message"]["from"]["id"] = json!(456);
    reply
        .send(json!([stranger, msg(2, "/status"), msg(2, "/limits")]))
        .unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "sendMessage");
    assert_eq!(request["chat_id"], 123);
    assert_eq!(request["protect_content"], false);
    assert_eq!(
        request["reply_markup"]["inline_keyboard"][0][0]["text"],
        "📁 Проекты"
    );
    assert!(request["text"].as_str().unwrap().contains(VERSION));
    reply.send(json!(true)).unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "getUpdates");
    assert_eq!(request["offset"], 3);
    assert_eq!(
        request["allowed_updates"],
        json!(["message", "callback_query"])
    );
    let scope = read(&store).unwrap().scope;
    let data = format!("{}:/alert_done", &scope[..10]);
    reply
        .send(
            json!([{"update_id":3,"callback_query":{"id":"query","data":data,
        "from":{"id":123,"is_bot":false},"message":{"date":now(),"from":{"is_bot":true},
        "message_id":77,"chat":{"type":"private","id":123}}}}]),
        )
        .unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "answerCallbackQuery");
    assert_eq!(request["callback_query_id"], "query");
    reply.send(json!(true)).unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "editMessageReplyMarkup");
    assert_eq!(request["message_id"], 77);
    let buttons = request["reply_markup"]["inline_keyboard"]
        .as_array()
        .unwrap();
    assert_eq!(buttons.len(), 7);
    assert_eq!(buttons[0][0]["text"], "○ Готово");
    assert!(!read(&store).unwrap().notice("done"));
    reply.send(json!(true)).unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "getUpdates");
    assert_eq!(request["offset"], 4);
    reply.send(json!([{"update_id":4,"callback_query":{"id":"page","data":format!("{}:/projects_0",&scope[..10]),
        "from":{"id":123,"is_bot":false},"message":{"date":now(),"from":{"is_bot":true},
        "message_id":88,"chat":{"type":"private","id":123}}}}])).unwrap();
    let (name, _, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "answerCallbackQuery");
    reply.send(json!(true)).unwrap();
    let (name, request, reply) = rx.recv().await.unwrap();
    assert_eq!(name, "editMessageText");
    assert_eq!(request["message_id"], 88);
    assert!(request["text"]
        .as_str()
        .unwrap()
        .contains("Выберите проект"));
    reply.send(json!(true)).unwrap();
    let (name, request, _pending) = rx.recv().await.unwrap();
    assert_eq!(name, "getUpdates");
    assert_eq!(request["offset"], 5);
    update(&store, |c, _| {
        c.notices.push("permission".into());
        Ok(())
    })
    .unwrap();
    signal(&store, "first", "permission", "not-printed");
    let (name, request, reply) = timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(name, "sendMessage");
    assert!(request["text"].as_str().unwrap().contains("Подтвердите"));
    assert!(!request["text"].as_str().unwrap().contains("not-printed"));
    reply.send(json!(true)).unwrap();
    apply(&store, Action::Stop).unwrap();
    timeout(Duration::from_secs(5), service)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn long_messages_are_paginated_without_leaking_context_or_other_chats() {
    let (_dir, s) = fixture();
    let end = "🧪".repeat(3000) + "last";
    s.open().unwrap().execute("INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
          VALUES(1,'first','codex','a','hello','private context',?1,'done','',1,'first')",[end]).unwrap();
    update(&s, |c, _| {
        c.chat = "first".into();
        c.project = c.chat.clone();
        c.access.history = true;
        Ok(())
    })
    .unwrap();
    let c = read(&s).unwrap();
    let head = commands::dispatch(&s, &c, "/read_1_0").await.unwrap();
    assert!(head.text.encode_utf16().count() < 4000 && !head.text.contains("private context"));
    let next = &head.rows[0][0].1;
    let tail = commands::dispatch(&s, &c, next).await.unwrap();
    assert!(tail.text.ends_with("last"));
    s.open()
        .unwrap()
        .execute("UPDATE chats SET archived=1 WHERE id='first'", [])
        .unwrap();
    assert!(commands::dispatch(&s, &c, next).await.is_err());
}

#[tokio::test]
async fn language_buttons_and_protection_are_independent_of_access() {
    let (_dir, store) = fixture();
    update(&store, |c, _| {
        c.bot = "sample".into();
        c.project = "first".into();
        c.chat = "first".into();
        Ok(())
    })
    .unwrap();
    let before = read(&store).unwrap();
    assert!(!before.protect);
    let menu = commands::dispatch(&store, &before, "🌐 Язык")
        .await
        .unwrap();
    assert_eq!(menu.rows.len(), 3);
    let chosen = commands::dispatch(&store, &before, &menu.rows[1][0].1)
        .await
        .unwrap();
    assert!(chosen.text.contains("Choose a project"));
    let en = read(&store).unwrap();
    assert!(en.language == Language::En);
    let projects = commands::dispatch(&store, &en, "📁 Projects")
        .await
        .unwrap();
    assert!(projects.text.contains("Choose a project"));
    assert_eq!(projects.rows.len(), 1);
    assert!(projects.rows[0][0].1.starts_with("/project_"));
    assert!(projects.rows[0][0].0.starts_with("✓ "));
    assert!(!projects.text.contains("/project_"));
    assert!(commands::dispatch(&store, &en, "/language_unknown")
        .await
        .is_err());
    let action = |scope: &str| Action::Preferences {
        scope: scope.into(),
        language: Some(Language::Zh),
        protect: Some(true),
    };
    assert!(apply(&store, action("stale")).is_err());
    apply(&store, action(&before.scope)).unwrap();
    let after = read(&store).unwrap();
    assert!(after.access == before.access && after.protect && after.language == Language::Zh);
    assert_eq!(after.chat, before.chat);
    assert_eq!(after.notices, before.notices);
    let mut client = api::Api::new("123456:example_only_aaaaaaaaaaaaaaa".into()).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    client.mock = Some(tx);
    let message = commands::dispatch(&store, &after, "/settings")
        .await
        .unwrap();
    let mut keys = message
        .rows
        .iter()
        .flatten()
        .filter_map(|(_, cmd)| cmd.strip_prefix("/alert_"))
        .collect::<Vec<_>>();
    keys.sort_unstable();
    let mut expected = NOTICES.iter().map(|(key, _)| *key).collect::<Vec<_>>();
    expected.sort_unstable();
    assert_eq!(keys, expected);
    let (sent, ()) = tokio::join!(client.send(123, &after, message), async {
        let (_, body, reply) = rx.recv().await.unwrap();
        assert!(body["text"].as_str().unwrap().contains("通知"));
        assert_eq!(body["protect_content"], true);
        assert!(
            body["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
                .as_str()
                .unwrap()
                .len()
                <= 64
        );
        reply.send(json!(true)).unwrap();
    });
    sent.unwrap();
}

#[test]
fn callbacks_require_current_scope_owner_chat_and_a_menu_command() {
    let (_dir, store) = fixture();
    let c = read(&store).unwrap();
    let prefix = &c.scope[..10];
    let button = |seq: i64, user: i64, chat: i64, data: &str| {
        json!({
            "update_id":seq,"callback_query":{"id":"query","data":data,
                "from":{"id":user,"is_bot":false},
                "message":{"date":now(),"from":{"is_bot":true},"chat":{"type":"private","id":chat}}}
        })
    };
    let press = |v| api::claim(&store, &c.run, &v).unwrap();
    let data = format!("{prefix}:/language_en");
    assert!(press(button(1, 456, 123, &data)).is_none());
    assert!(press(button(2, 123, 456, &data)).is_none());
    assert!(press(button(3, 123, 123, "old:/language_en")).is_none());
    assert!(press(button(4, 123, 123, &format!("{prefix}:run task"))).is_none());
    assert!(press(button(5, 123, 123, &format!("{prefix}:/stop"))).is_none());
    assert_eq!(press(button(6, 123, 123, &data)).unwrap().1, "/language_en");
    assert!(press(button(6, 123, 123, &data)).is_none());
    let agents = "/subagents_abcdef123456_8";
    assert_eq!(
        press(button(7, 123, 123, &format!("{prefix}:{agents}")))
            .unwrap()
            .1,
        agents
    );
}
#[tokio::test]
async fn chat_controls_restore_only_the_verified_account_and_its_own_subagent_limit() {
    let (_dir, s) = fixture();
    s.open()
        .unwrap()
        .execute_batch(
            "
        INSERT INTO chats(id,project) VALUES('other','first');
        INSERT INTO profiles(id,name,provider,enabled) VALUES('plus','Plus','codex',1);
        INSERT INTO profile_logins VALUES('codex','A'),('plus','B');
    ",
        )
        .unwrap();
    let command = async |text: &str| commands::dispatch(&s, &read(&s).unwrap(), text).await;
    assert!(command("/subagents")
        .await
        .unwrap()
        .text
        .contains("выключена"));
    update(&s, |c, _| {
        c.access.control = true;
        Ok(())
    })
    .unwrap();
    let first = format!("/chat_{}", &digest("first")[..12]);
    let other = format!("/chat_{}", &digest("other")[..12]);
    let menu = command(&first).await.unwrap();
    assert!(menu.rows.iter().flatten().any(|(_, cmd)| cmd == "/account"));
    let accounts = command("👤 Аккаунт").await.unwrap();
    let plus = &accounts
        .rows
        .iter()
        .flatten()
        .find(|(t, _)| t.contains("Plus"))
        .unwrap()
        .1;
    let original = &accounts
        .rows
        .iter()
        .flatten()
        .find(|(_, cmd)| cmd != plus)
        .unwrap()
        .1;
    command(plus).await.unwrap();
    let buttons = command("👥 Субагенты").await.unwrap();
    let three = &buttons.rows[0][2].1;
    assert!(command(&format!("{}9", three)).await.is_err());
    command(three).await.unwrap();
    assert_eq!(read(&s).unwrap().current_limit(), Some(3));
    let status = command("/status").await.unwrap();
    assert!(status
        .rows
        .iter()
        .flatten()
        .any(|(t, cmd)| cmd == "/subagents" && t.contains("до 3")));
    command(&other).await.unwrap();
    assert!(command(plus).await.is_err());
    let choices = command("/account").await.unwrap();
    command(&choices.rows[0][0].1).await.unwrap();
    assert!(command(three).await.is_err());
    assert_eq!(read(&s).unwrap().current_limit(), None);
    command(&first).await.unwrap();
    assert_eq!(read(&s).unwrap().profile, "plus");
    assert_eq!(read(&s).unwrap().current_limit(), Some(3));
    command(&buttons.rows[2][0].1).await.unwrap();
    assert_eq!(read(&s).unwrap().current_limit(), None);
    command(&buttons.rows[1][3].1).await.unwrap();
    assert_eq!(read(&s).unwrap().current_limit(), Some(8));
    command(original).await.unwrap();
    assert_eq!(read(&s).unwrap().current_limit(), None);
    assert!(command(three).await.is_err());
    command(plus).await.unwrap();
    s.open()
        .unwrap()
        .execute(
            "UPDATE profile_logins SET identity='C' WHERE profile='plus'",
            [],
        )
        .unwrap();
    assert!(command(three).await.is_err());
    assert!(command(&first).await.unwrap().text.contains("/account"));
    assert!(read(&s).unwrap().profile.is_empty());
    assert!(command(plus).await.is_err());
    let c = read(&s).unwrap();
    apply(
        &s,
        Action::Configure {
            scope: c.scope,
            access: Access::default(),
            notices: vec![],
        },
    )
    .unwrap();
    assert!(read(&s).unwrap().targets.is_empty());
    assert!(command(&first).await.is_err());
}
#[tokio::test]
async fn stale_project_grant_shows_how_to_select_projects_without_disclosing_names() {
    let (_dir, store) = fixture();
    update(&store, |c, _| {
        c.access.projects = vec!["deleted".into()];
        c.project = "deleted".into();
        Ok(())
    })
    .unwrap();
    let c = read(&store).unwrap();
    let list = commands::dispatch(&store, &c, "/projects").await.unwrap();
    assert!(list.rows.is_empty() && list.text.contains("Доступные проекты"));
    let status = commands::dispatch(&store, &c, "/status").await.unwrap();
    assert!(!status
        .rows
        .iter()
        .flatten()
        .any(|(_, cmd)| matches!(cmd.as_str(), "/chats" | "/tasks" | "/account")));
}
