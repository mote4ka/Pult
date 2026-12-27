use super::*;
use tokio::time::sleep;

// Store only event metadata. Read answer text just before delivery, after
// rechecking the current permissions, chat and operation.
pub(super) fn enqueue(
    db: &Connection,
    c: &Config,
    project: &str,
    kind: &str,
    key: &str,
) -> Result<()> {
    if !c.active
        || c.owner.is_none()
        || (!project.is_empty() && !c.allowed(project))
        || (kind != "paired" && !c.notice(kind))
    {
        return Ok(());
    }
    db.execute(
        "INSERT OR IGNORE INTO events(scope,created,project,kind,ref) VALUES(?1,?2,?3,?4,?5)",
        params![c.scope, now(), project, kind, key],
    )?;
    db.execute(
        "DELETE FROM events WHERE created<?1 OR seq<=(SELECT max(seq) FROM events)-256",
        [now() - 86400],
    )?;
    Ok(())
}
pub(crate) fn signal(store: &Store, project: &str, kind: &str, key: &str) {
    if !exists(store) {
        return;
    }
    let _ = update(store, |c, db| enqueue(db, c, project, kind, key));
}
pub(crate) fn early_failure(store: &Store, project: &str, op: &str) {
    if matches!(
        store.open().and_then(|db| Ok(db
            .prepare("SELECT 1 FROM operations WHERE id=?1")?
            .exists([op])?)),
        Ok(false)
    ) {
        signal(store, project, "failed", &format!("early-{op}"));
    }
}
pub(crate) fn finished(store: &Store, turn: i64, kind: &str) {
    if !exists(store) {
        return;
    }
    let lookup = || -> Result<(String, String)> {
        let db = store.open()?;
        Ok(db.query_row(
            "SELECT t.project,o.id FROM turns t JOIN operations o ON t.id=o.turn_id WHERE t.id=?1",
            [turn],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    };
    if let Ok((project, operation)) = lookup() {
        signal(store, &project, kind, &operation)
    }
}

struct Event {
    seq: i64,
    scope: String,
    created: i64,
    project: String,
    kind: String,
    key: String,
}
fn next(store: &Store) -> Result<Option<Event>> {
    Ok(open(store)?
        .query_row(
            "SELECT seq,scope,created,project,kind,ref FROM events ORDER BY seq LIMIT 1",
            [],
            |r| {
                Ok(Event {
                    seq: r.get(0)?,
                    scope: r.get(1)?,
                    created: r.get(2)?,
                    project: r.get(3)?,
                    kind: r.get(4)?,
                    key: r.get(5)?,
                })
            },
        )
        .optional()?)
}
fn content(store: &Store, c: &Config, e: &Event) -> Result<Option<Message>> {
    let l = c.language;
    if !c.active || c.owner.is_none() || c.scope != e.scope || now() - e.created > 86400 {
        return Ok(None);
    }
    if e.kind == "paired" {
        return Ok(Some(l.t("✅ Pult подключён. Выберите проекты и права в настройках на компьютере. Команды — /help",
            "✅ Pult connected. Select projects and permissions on your computer. Commands · /help",
            "✅ Pult 已连接。请在电脑上选择项目和权限。命令 · /help").into()));
    }
    if !c.notice(&e.kind) {
        return Ok(None);
    }
    if e.project.is_empty() {
        if !c.access.limits {
            return Ok(None);
        }
        return limits::render(store, l, &e.kind, &e.key);
    }
    if !c.allowed(&e.project) {
        return Ok(None);
    }
    let db = store.open()?;
    let Some(name) = db
        .query_row("SELECT name FROM projects WHERE id=?1", [&e.project], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    else {
        return Ok(None);
    };
    let title = api::clip(&name, 100);
    let text = match e.kind.as_str() {
        "permission" if now() - e.created < 180 => {
            format!(
                "🔐 {title} · {}",
                l.t(
                    "Подтвердите действие в Pult на компьютере.",
                    "Approve the action in Pult on your computer.",
                    "请在电脑上的 Pult 中批准操作。"
                )
            )
        }
        "schedule" => format!(
            "🗓 {title} · {}",
            l.t(
                "Задача по расписанию передана на запуск.",
                "Scheduled task submitted.",
                "已提交定时任务。"
            )
        ),
        "failed" if e.key.starts_with("early-") => {
            format!(
                "⚠️ {title} · {}",
                l.t(
                    "Запрос не запущен. Проверьте очередь, модель и лимиты в Pult.",
                    "Task did not start. Check the queue, model and quotas in Pult.",
                    "任务未启动。请在 Pult 中检查队列、模型和额度。"
                )
            )
        }
        "done" | "failed" | "stopped" => {
            let Some((id,chat,answer,chat_id))=db.query_row("SELECT t.id,c.title,CASE WHEN ?4 THEN t.answer ELSE '' END,c.id
                FROM turns t JOIN operations o ON t.id=o.turn_id JOIN chats c ON c.id=t.chat
                WHERE o.id=?1 AND t.project=?2 AND t.state=?3 AND c.archived=0 AND c.project=t.project",
                params![e.key,e.project,e.kind,c.access.answers && e.kind=="done"],
                |r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).optional()? else{return Ok(None)};
            let icon = match e.kind.as_str() {
                "done" => "✅",
                "failed" => "⚠️",
                _ => "⏹",
            };
            let mut m = Message::heading(&format!("{icon} {} #{id}", l.notice(&e.kind)));
            m.plain(&format!("\n{title}"));
            if c.access.history {
                m.plain(&format!(" · {}", api::clip(&chat, 90)));
            }
            if !answer.is_empty() {
                m.plain("\n\n");
                m.markdown(&answer);
                m.truncate(3900);
            }
            let mut row = vec![(l.home()[1][1].into(), "/tasks".into())];
            if c.access.history || c.access.control {
                row.insert(
                    0,
                    (
                        l.t("Открыть чат", "Open chat", "打开聊天").into(),
                        format!("/chat_{}", &digest(&chat_id)[..12]),
                    ),
                );
            }
            m.rows.push(row);
            return Ok(Some(m));
        }
        _ => return Ok(None),
    };
    Ok(Some(text.into()))
}
pub(super) async fn delivery(store: &Store, run: &str, api: &api::Api) -> Result<()> {
    let mut backoff = 2;
    loop {
        sleep(Duration::from_millis(1150)).await;
        let Some(e) = next(store)? else { continue };
        let c = read(store)?;
        if !c.active || c.run != run {
            return Ok(());
        }
        let message = {
            let Ok(_guard) = store.activity(false) else {
                continue;
            };
            content(store, &c, &e)?
        };
        if let Some(text) = message {
            let current = read(store)?;
            if !current.matches(&c) {
                continue;
            }
            if let Err(p) = api.send(c.owner.ok_or(INVALID)?, &current, text).await {
                let wait = match p {
                    api::Problem::Slow(n) => n,
                    _ => backoff,
                };
                backoff = (backoff * 2).min(60);
                sleep(Duration::from_secs(wait)).await;
                continue;
            }
        }
        backoff = 2;
        open(store)?.execute(
            "DELETE FROM events WHERE seq=?1 AND scope=?2 AND kind=?3 AND ref=?4",
            params![e.seq, e.scope, e.kind, e.key],
        )?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn notification_checks_scope_switches_and_text_independently() {
        let (_dir, store) = super::super::tests::fixture();
        let db = store.open().unwrap();
        db.execute_batch("INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
          VALUES(1,'first','codex','a','private prompt','context','### Title

**private answer**','done','',1,'first');
          INSERT INTO operations VALUES('op',1);").unwrap();
        finished(&store, 1, "done");
        finished(&store, 1, "done");
        assert_eq!(
            open(&store)
                .unwrap()
                .query_row("SELECT count(*) FROM events", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        let mut c = read(&store).unwrap();
        let e = next(&store).unwrap().unwrap();
        let text = content(&store, &c, &e).unwrap().unwrap();
        assert!(!text.text.contains("private"));
        c.access.answers = true;
        let text = content(&store, &c, &e).unwrap().unwrap();
        assert!(text.text.contains("private answer") && !text.text.contains("private prompt"));
        assert!(
            text.text.contains("Title") && !text.text.contains("###") && !text.text.contains("**")
        );
        assert!(text.entities.len() >= 3);
        c.language = Language::En;
        let localized = content(&store, &c, &e).unwrap().unwrap();
        assert!(
            localized.text.contains("Task completed") && localized.text.contains("private answer")
        );
        c.notices.clear();
        assert!(content(&store, &c, &e).unwrap().is_none());
        c.notices.push("done".into());
        c.scope = id();
        assert!(content(&store, &c, &e).unwrap().is_none());
    }
}
