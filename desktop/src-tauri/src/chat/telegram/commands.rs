use super::super::{background, permitted};
use super::*;
use crate::{
    domain::{Change, Conversation, Snapshot},
    providers::Generation,
};
use api::clip;

fn tag(value: &str) -> String {
    digest(value)[..12].to_owned()
}
fn allowed_account(store: &Store, project: &str, profile: &str) -> Result<String> {
    let db = store.open()?;
    if !permitted(&db, project, profile, true)? {
        return Err(INVALID);
    }
    Ok(db.query_row(
        "SELECT identity FROM profile_logins WHERE profile=?1",
        [profile],
        |r| r.get(0),
    )?)
}
fn policy(store: &Store, project: &str) -> Result<String> {
    Ok(digest(
        &serde_json::to_string(&crate::permissions::effective(&store.open()?, project)?)
            .map_err(|_| INVALID)?,
    ))
}

// A queued message cannot acquire a later grant or survive revocation before submission.
#[derive(Serialize, Deserialize)]
pub(in crate::chat) struct Permit {
    scope: String,
    run: String,
    rights: String,
}
impl Permit {
    pub(in crate::chat) fn check(&self, store: &Store, r: &Request) -> Result<()> {
        let c = read(store)?;
        if c.scope != self.scope
            || c.run != self.run
            || !c.access.control
            || !c.allowed(&r.project)
            || allowed_account(store, &r.project, &r.profile)? != r.identity
            || self.rights != policy(store, &r.project)?
            || r.fresh
            || r.subagents
            || !r.context.is_empty()
            || r.approval.is_some()
            || !r.attachments.is_empty()
        {
            return Err(INVALID);
        }
        Ok(())
    }
}
fn edit(store: &Store, c: &Config, f: impl FnOnce(&mut Config)) -> Result<()> {
    update(store, |next, _| {
        if !next.matches(c) {
            return Err(INVALID);
        }
        f(next);
        Ok(())
    })
}
fn title(c: &Config, chat: &Conversation) -> String {
    if c.access.history && !chat.title.is_empty() {
        clip(&chat.title, 85)
    } else {
        format!("{} {}", c.language.t("Чат", "Chat", "聊天"), tag(&chat.id))
    }
}
fn current<'a>(c: &Config, s: &'a Snapshot) -> Result<&'a Conversation> {
    s.chats
        .iter()
        .find(|t| !t.archived && t.id == c.chat && c.allowed(&t.project) && t.project == c.project)
        .ok_or(INVALID)
}
fn help(l: Language) -> Message {
    let mut m = Message::heading(l.t("Pult · личный чат", "Pult · private chat", "Pult · 私聊"));
    m.plain(l.t(
        "\n\nВыберите проект и чат, затем отправьте текст задачи.\n\n/projects → /chats · Выбор чата\n/history · Переписка\n/account · Аккаунт для новых задач\n/model · Модель и уровень рассуждений\n/tasks · Задачи и очередь\n/stop · Остановить текущую задачу\n\n/status · Состояние\n/limits · Лимиты и сбросы\n/settings · Уведомления\n/language · Язык бота\n\nПрава и разрешения подтверждаются на компьютере в Pult.",
        "\n\nChoose a project and chat, then send a task as text.\n\n/projects → /chats · Choose a chat\n/history · Messages\n/account · Account for new tasks\n/model · Model and reasoning effort\n/tasks · Tasks and queue\n/stop · Stop the current task\n\n/status · Connection and selection\n/limits · Quotas and resets\n/settings · Alerts\n/language · Bot language\n\nManage permissions and approve actions in Pult on your computer.",
        "\n\n选择项目和聊天，然后发送任务文本。\n\n/projects → /chats · 选择聊天\n/history · 聊天记录\n/account · 新任务的账号\n/model · 模型和推理强度\n/tasks · 任务与队列\n/stop · 停止当前任务\n\n/status · 当前状态\n/limits · 额度和重置时间\n/settings · 通知\n/language · 机器人语言\n\n请在电脑上的 Pult 中管理权限并批准操作。"
    ));
    m
}

fn menu(c: &Config) -> Message {
    let l = c.language;
    let mut m = Message::heading(l.t("🔔 Уведомления", "🔔 Notifications", "🔔 通知"));
    m.plain(l.t(
        "\n\n✓ Включено    ○ Выключено\nНажмите на событие, чтобы изменить настройку. Если сброс вернул доступ, придёт одно уведомление.",
        "\n\n✓ On    ○ Off\nTap an event to toggle it. A reset that restores access sends just one alert.",
        "\n\n✓ 已开启    ○ 已关闭\n点击切换通知。额度重置并恢复时只通知一次。",
    ));
    let toggle = |key: &str, label: &str| {
        let mark = if c.notice(key) { "✓" } else { "○" };
        (format!("{mark} {label}"), format!("/alert_{key}"))
    };
    for [(a, left), (b, right)] in [
        [
            ("done", l.t("Готово", "Completed", "完成")),
            ("failed", l.t("Ошибка", "Failed", "失败")),
        ],
        [
            ("stopped", l.t("Остановка", "Stopped", "停止")),
            ("permission", l.t("Разрешения", "Approvals", "批准")),
        ],
        [
            ("schedule", l.t("По расписанию", "Scheduled", "定时启动")),
            ("subscription", l.t("Подписка", "Subscription", "订阅")),
        ],
        [
            ("warning", l.notice("warning")),
            ("critical", l.notice("critical")),
        ],
        [
            ("forecast", l.t("Менее часа", "Under 1 h", "不到一小时")),
            ("exhausted", l.t("Лимит 0%", "Quota 0%", "额度 0%")),
        ],
        [
            ("reset", l.t("Сброс", "Reset", "额度重置")),
            ("recovery", l.t("Восстановлен", "Restored", "额度恢复")),
        ],
    ] {
        m.rows.push(vec![toggle(a, left), toggle(b, right)]);
    }
    m.button(l.home()[2][1], "/language");
    m
}

fn language_menu(store: &Store, c: &Config, arg: &str) -> Result<Message> {
    use language::LANGUAGES;
    if arg.is_empty() {
        let mut m = Message::heading("🌐 Русский · English · 简体中文");
        for (lang, label, key) in LANGUAGES {
            let mark = if c.language == lang { "✓ " } else { "" };
            m.button(format!("{mark}{label}"), format!("/language_{key}"));
        }
        return Ok(m);
    }
    let (language, _, _) = LANGUAGES
        .into_iter()
        .find(|(_, _, key)| *key == arg)
        .ok_or(INVALID)?;
    edit(store, c, |cfg| cfg.language = language)?;
    Ok(help(language))
}

fn selected(label: &str, current: bool) -> String {
    if current {
        format!("✓ {label}")
    } else {
        label.to_owned()
    }
}

fn page(l: Language, lines: Vec<(String, String)>, cmd: &str, arg: &str) -> Message {
    let start = arg.parse::<usize>().unwrap_or_default();
    if lines.is_empty() {
        return l
            .t(
                "Список пуст. Проверьте права в Pult.",
                "No entries. Check permissions in Pult.",
                "列表为空。请在 Pult 中检查权限。",
            )
            .into();
    }
    if start >= lines.len() {
        return l
            .t(
                "Список изменился. Откройте его заново.",
                "The list changed. Reopen it.",
                "列表已更改，请重新打开。",
            )
            .into();
    }
    let title = match cmd {
        "projects" => l.t("📁 Выберите проект", "📁 Choose a project", "📁 选择项目"),
        "chats" => l.t("💬 Выберите чат", "💬 Choose a chat", "💬 选择聊天"),
        "account" => l.t("👤 Выберите аккаунт", "👤 Choose an account", "👤 选择账号"),
        _ => l.t(
            "🧠 Модель и рассуждения",
            "🧠 Model and reasoning",
            "🧠 模型和推理强度",
        ),
    };
    let mut m = Message::heading(title);
    let more = start + 10 < lines.len();
    if lines.len() > 10 {
        m.plain(&format!(
            "   {}/{}",
            start / 10 + 1,
            lines.len().div_ceil(10)
        ));
    }
    for (label, cmd) in lines.into_iter().skip(start).take(10) {
        m.button(clip(&label.replace(['\r', '\n'], " "), 62), cmd);
    }
    m.navigation(l, cmd, start, 10, more);
    m
}

// The list shows short excerpts. Longer messages can be opened in full,
// including content after the Telegram message size limit.
fn full_turn(store: &Store, c: &Config, arg: &str) -> Result<Message> {
    if !c.access.history || !c.allowed(&c.project) {
        return Err(INVALID);
    }
    let (turn, start) = arg.split_once('_').ok_or(INVALID)?;
    let turn: i64 = turn.parse().map_err(|_| INVALID)?;
    let start: usize = start.parse().map_err(|_| INVALID)?;
    let db = store.open()?;
    let (prompt, answer): (String, String) = db.query_row(
        "SELECT t.text,t.answer FROM turns t JOIN chats c ON c.id=t.chat
      WHERE t.id=?1 AND c.project=?2 AND t.project=c.project AND c.id=?3 AND c.archived=0",
        params![turn, c.project, c.chat],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut message = Message::default();
    message.bold(c.language.t("Вы", "You", "你"));
    message.plain(&format!(" · {prompt}\n\n"));
    message.bold("Pult");
    message.plain("\n");
    message.markdown(&answer);
    if !message.text.is_char_boundary(start) || start >= message.text.len() {
        return Err(INVALID);
    }
    if let Some(next) = message.page(start, 3750) {
        message.button(c.language.next(), format!("/read_{turn}_{next}"));
    }
    Ok(message)
}
fn history(store: &Store, c: &Config, before: &str) -> Result<Message> {
    if !c.access.history || !c.allowed(&c.project) {
        return Err(INVALID);
    }
    let db = store.open()?;
    let cursor = if before.is_empty() {
        i64::MAX
    } else {
        before.parse().map_err(|_| INVALID)?
    };
    let mut q=db.prepare("SELECT t.id,t.text,t.answer,t.state FROM turns t JOIN chats c ON c.id=t.chat
        WHERE c.id=?1 AND c.project=?2 AND t.project=c.project AND c.archived=0 AND t.id<?3 ORDER BY t.id DESC LIMIT 3")?;
    let rows = q
        .query_map(params![c.chat, c.project, cursor], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let l = c.language;
    if rows.is_empty() {
        return Ok(l
            .t("Сообщений пока нет.", "No messages yet.", "暂无消息。")
            .into());
    }
    let mut m = Message::default();
    for (id, text, answer, status) in rows.iter().take(2).rev() {
        if !m.text.is_empty() {
            m.plain("\n\n");
        }
        m.bold(&format!("#{id} {}", l.t("Вы", "You", "你")));
        m.plain(&format!(" · {}\n", clip(text, 420)));
        m.bold("Pult");
        m.plain("\n");
        if answer.is_empty() {
            m.plain(if status == "failed" {
                l.t("Ошибка", "Failed", "失败")
            } else {
                l.t("Ответа пока нет", "No reply yet", "尚未回复")
            });
        } else {
            m.preview(answer, 1350);
        }
        m.button(
            format!("{} #{id}", l.t("Полностью", "Read in full", "阅读全文")),
            format!("/read_{id}_0"),
        );
    }
    if rows.len() > 2 {
        m.button(
            l.t("← Раньше", "← Older messages", "← 更早的消息"),
            format!("/history_{}", rows[1].0),
        );
    }
    Ok(m)
}
fn tasks(store: &Store, c: &Config, s: &Snapshot, stop: bool, arg: &str) -> Result<Message> {
    let l = c.language;
    let list = queue::list(store)?;
    let mut message = Message::heading(l.home()[1][1]);
    let start = if stop {
        0
    } else {
        arg.parse::<usize>().unwrap_or_default()
    };
    let mut more = false;
    for t in list
        .into_iter()
        .filter(|t| c.allowed(&t.project))
        .skip(start)
    {
        let key = tag(&t.operation);
        if stop && (key == arg || (arg.is_empty() && c.chat == t.chat && c.project == t.project)) {
            if !c.access.control || !read(store)?.matches(c) {
                return Err(INVALID);
            }
            queue::cancel(store, &t.operation)?;
            return Ok(l
                .t("Остановка запрошена.", "Stop requested.", "已请求停止。")
                .into());
        }
        let status = if t.cancelled {
            l.t("Останавливается", "Stopping", "正在停止")
        } else if t.running {
            l.t("В работе", "Running", "运行中")
        } else {
            l.t("В очереди", "Queued", "排队中")
        };
        if stop {
            continue;
        }
        if message.rows.len() == 10 {
            more = true;
            break;
        }
        let label = s
            .chats
            .iter()
            .find(|chat| chat.id == t.chat && chat.project == t.project && !chat.archived)
            .map(|chat| title(c, chat))
            .unwrap_or_else(|| tag(&t.chat));
        let elapsed = (crate::storage::now_millis() - t.started).max(0) / 1000;
        let mut row = vec![(
            format!(
                "{status} · {}:{:02} · {}",
                elapsed / 60,
                elapsed % 60,
                clip(&label, 36)
            ),
            format!("/chat_{}", tag(&t.chat)),
        )];
        if c.access.control && !t.cancelled {
            row.push((
                l.t("⏹ Стоп", "⏹ Stop", "⏹ 停止").into(),
                format!("/stop_{key}"),
            ));
        }
        message.rows.push(row);
    }
    if stop {
        return Ok(l
            .t(
                "Нет подходящей фоновой задачи. Проверьте /tasks.",
                "No matching task. Check /tasks.",
                "没有匹配的任务。请查看 /tasks。",
            )
            .into());
    }
    message.navigation(l, "tasks", start, 10, more);
    Ok(if message.rows.is_empty() {
        l.t(
            "Нет фоновых задач в доступных проектах.",
            "No background tasks in shared projects.",
            "可用项目中没有后台任务。",
        )
        .into()
    } else {
        message
    })
}

pub(super) async fn dispatch(store: &Store, c: &Config, text: &str) -> Result<Message> {
    if c.owner.is_none() || !read(store)?.matches(c) {
        return Err(INVALID);
    }
    let l = c.language;
    let text = language::shortcut(text);
    let command = text.starts_with('/');
    let raw = text
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_start_matches('/')
        .split('@')
        .next()
        .unwrap_or("");
    let (cmd, arg) = raw.split_once('_').unwrap_or((raw, ""));
    let cmd = if command { cmd } else { "" };
    if matches!(cmd, "start" | "help") {
        return Ok(help(l));
    }
    if cmd == "language" {
        return language_menu(store, c, arg);
    }
    if cmd == "settings" {
        return Ok(menu(c));
    }
    if cmd == "alert" {
        if !NOTICES.iter().any(|(n, _)| *n == arg) {
            return Err(INVALID);
        }
        edit(store, c, |cfg| {
            if cfg.notice(arg) {
                cfg.notices.retain(|n| n != arg)
            } else {
                cfg.notices.push(arg.into())
            }
        })?;
        return Ok(menu(&read(store)?));
    }
    let _guard = store.activity(false)?;
    if cmd == "limits" {
        return if c.access.limits {
            limits::summary(store, l, arg)
        } else {
            Ok(l.t(
                "Включите доступ к лимитам в Pult.",
                "Enable quota access in Pult.",
                "请在 Pult 中启用额度访问。",
            )
            .into())
        };
    }
    let s = store.workspace()?;
    match cmd {
        "status" => {
            let active = current(c, &s).ok();
            let name = s
                .projects
                .iter()
                .find(|p| p.id == c.project && c.allowed(&p.id))
                .map(|p| p.name.as_str())
                .unwrap_or("—");
            let account = s
                .profiles
                .iter()
                .find(|p| (c.access.control || c.access.limits) && p.id == c.profile && p.enabled)
                .map(|p| p.name.as_str())
                .unwrap_or("—");
            let mut m = Message::heading(&format!(
                "🟢 Pult {VERSION} · {}",
                l.t("на связи", "online", "在线")
            ));
            for (label, value) in [
                (l.t("Проект", "Project", "项目"), clip(name, 120)),
                (
                    l.t("Чат", "Chat", "聊天"),
                    active.map(|t| title(c, t)).unwrap_or_else(|| "—".into()),
                ),
                (l.t("Аккаунт", "Account", "账号"), clip(account, 100)),
                (
                    l.t("Модель", "Model", "模型"),
                    format!(
                        "{} {}",
                        active.and_then(|t| t.model.as_deref()).unwrap_or("—"),
                        active.and_then(|t| t.effort.as_deref()).unwrap_or("")
                    ),
                ),
                (
                    l.t("Доступно проектов", "Shared projects", "可用项目"),
                    c.access.projects.len().to_string(),
                ),
            ] {
                if value.trim() != "—" {
                    m.plain(&format!("\n{label}   "));
                    m.bold(value.trim());
                }
            }
            let home = l.home();
            if !c.access.projects.is_empty() {
                let mut row = vec![(home[0][0].into(), "/projects".into())];
                if c.allowed(&c.project) {
                    row.push((home[0][1].into(), "/chats".into()));
                }
                m.rows.push(row);
            }
            if c.access.control && active.is_some() {
                m.rows.push(vec![
                    (
                        l.t("👤 Аккаунт", "👤 Account", "👤 账号").into(),
                        "/account".into(),
                    ),
                    (
                        l.t("🧠 Модель", "🧠 Model", "🧠 模型").into(),
                        "/model".into(),
                    ),
                ]);
            }
            let mut row = Vec::new();
            if !c.access.projects.is_empty() {
                row.push((home[1][1].into(), "/tasks".into()));
            }
            if c.access.limits {
                row.push((home[1][0].into(), "/limits".into()));
            }
            if c.access.history && active.is_some() {
                row.push((home[0][2].into(), "/history".into()));
            }
            if !row.is_empty() {
                m.rows.push(row);
            }
            return Ok(m);
        }
        "projects" => {
            return Ok(page(
                l,
                s.projects
                    .iter()
                    .filter(|p| c.allowed(&p.id))
                    .map(|p| {
                        (
                            selected(&p.name, p.id == c.project),
                            format!("/project_{}", tag(&p.id)),
                        )
                    })
                    .collect(),
                cmd,
                arg,
            ))
        }
        "project" => {
            let p = s
                .projects
                .iter()
                .find(|p| c.allowed(&p.id) && tag(&p.id) == arg)
                .ok_or(INVALID)?;
            edit(store, c, |v| {
                v.reset_target();
                v.project = p.id.clone()
            })?;
            let mut m = Message::heading(&format!("📁 {}", p.name));
            m.button(
                l.t("Выбрать чат →", "Choose a chat →", "选择聊天 →"),
                "/chats",
            );
            return Ok(m);
        }
        "tasks" | "stop" => return tasks(store, c, &s, cmd == "stop", arg),
        "chats" => {
            if !c.allowed(&c.project) {
                return Ok(l
                    .t(
                        "Сначала выберите /projects",
                        "Choose a project first with /projects",
                        "请先使用 /projects 选择项目",
                    )
                    .into());
            }
            return Ok(page(
                l,
                s.chats
                    .iter()
                    .filter(|t| !t.archived && t.project == c.project)
                    .map(|t| {
                        (
                            format!("{} · {}", selected(&title(c, t), t.id == c.chat), t.turns),
                            format!("/chat_{}", tag(&t.id)),
                        )
                    })
                    .collect(),
                cmd,
                arg,
            ));
        }
        "chat" => {
            let chat = s
                .chats
                .iter()
                .find(|t| !t.archived && c.allowed(&t.project) && tag(&t.id) == arg)
                .ok_or(INVALID)?;
            let project = s
                .projects
                .iter()
                .find(|p| p.id == chat.project)
                .ok_or(INVALID)?;
            let profile = chat
                .recipient
                .as_ref()
                .map(|r| &r.id)
                .or(project.pinned.as_ref());
            let recipient = profile
                .filter(|_| c.access.control || c.access.limits)
                .and_then(|p| {
                    allowed_account(store, &chat.project, p)
                        .ok()
                        .map(|identity| (p, identity))
                });
            edit(store, c, |v| {
                v.reset_target();
                v.project = chat.project.clone();
                v.chat = chat.id.clone();
                if let Some((id, identity)) = &recipient {
                    v.profile = (*id).clone();
                    v.identity = identity.clone()
                }
            })?;
            let account = recipient
                .and_then(|(id, _)| s.profiles.iter().find(|p| &p.id == id))
                .map(|p| p.name.as_str())
                .unwrap_or(l.t("выберите /account", "choose /account", "请选择 /account"));
            let mut m = Message::heading(&format!("💬 {} · {}", project.name, title(c, chat)));
            if c.access.control {
                m.plain(&format!(
                    "\n{} · {account}\n",
                    l.t("Аккаунт", "Account", "账号")
                ));
                m.plain(l.t(
                    "Отправьте текст новой задачи.",
                    "Send a task as text.",
                    "请发送任务文本。",
                ));
                m.rows.push(vec![
                    (
                        l.t("👤 Аккаунт", "👤 Account", "👤 账号").into(),
                        "/account".into(),
                    ),
                    (
                        l.t("🧠 Модель", "🧠 Model", "🧠 模型").into(),
                        "/model".into(),
                    ),
                ]);
            } else {
                m.plain(l.t(
                    "\nУправление задачами отключено в Pult.",
                    "\nTask control is disabled in Pult.",
                    "\nPult 已关闭任务控制。",
                ));
            }
            if c.access.history {
                m.button(l.home()[0][2], "/history");
            }
            return Ok(m);
        }
        "read" => {
            current(c, &s)?;
            return full_turn(store, c, arg);
        }
        "history" => {
            current(c, &s)?;
            return history(store, c, arg);
        }
        "account" | "model" | "" => (),
        _ => return Ok(help(l)),
    }
    if !c.access.control {
        return Ok(l
            .t(
                "Отправка запросов выключена в Pult.",
                "Sending tasks is disabled in Pult.",
                "Pult 已禁止发送任务。",
            )
            .into());
    }
    let Ok(chat) = current(c, &s) else {
        return Ok(l
            .t(
                "Сначала выберите /projects и /chats",
                "Choose /projects and /chats first",
                "请先选择 /projects 和 /chats",
            )
            .into());
    };
    if cmd == "account" {
        let mut lines = Vec::new();
        for p in &s.profiles {
            let Ok(identity) = allowed_account(store, &c.project, &p.id) else {
                continue;
            };
            let key = tag(&p.id);
            if arg == key {
                edit(store, c, |v| {
                    v.profile = p.id.clone();
                    v.identity = identity
                })?;
                return Ok(format!(
                    "👤 {}\n{}",
                    p.name,
                    l.t(
                        "Передаётся только новый текст. У каждого аккаунта своя сессия.",
                        "Only new text is sent. Each account has its own session.",
                        "只发送新文本。每个账号都有独立的会话。"
                    )
                )
                .into());
            }
            lines.push((
                selected(&p.name, p.id == c.profile),
                format!("/account_{key}"),
            ))
        }
        return Ok(page(l, lines, cmd, arg));
    }
    if c.profile.is_empty() {
        return Ok(l
            .t(
                "Выберите подтверждённый аккаунт через /account.",
                "Choose a verified account with /account.",
                "请使用 /account 选择已确认的账号。",
            )
            .into());
    }
    if allowed_account(store, &c.project, &c.profile)? != c.identity {
        return Err(INVALID);
    }
    let account = limits::account(store, &c.profile).await?;
    if !read(store)?.matches(c) || account.identity != c.identity {
        return Err(INVALID);
    }
    if cmd == "model" {
        let mut lines = Vec::new();
        for m in &account.models {
            let efforts = if m.efforts.is_empty() {
                vec![None]
            } else {
                m.efforts.iter().cloned().map(Some).collect()
            };
            for effort in efforts {
                let desc = format!("{} {}", m.id, effort.as_deref().unwrap_or(""));
                let key = tag(&format!("{}:{}:{desc}", chat.id, c.profile));
                if key == arg {
                    let _chat = queue::chat_guard(store, &chat.id)?;
                    store.apply(
                        s.revision,
                        Change::SetModel {
                            id: chat.id.clone(),
                            model: m.id.clone(),
                            effort,
                        },
                    )?;
                    return Ok(format!(
                        "{} · {desc}",
                        l.t(
                            "Модель чата обновлена",
                            "Chat model updated",
                            "已更新聊天模型"
                        )
                    )
                    .into());
                }
                lines.push((
                    selected(
                        desc.trim(),
                        chat.model.as_deref() == Some(m.id.as_str()) && chat.effort == effort,
                    ),
                    format!("/model_{key}"),
                ))
            }
        }
        return Ok(page(l, lines, cmd, arg));
    }
    if command {
        return Ok(help(l));
    }
    if account.authorize(&c.identity).is_err() {
        return Ok(l
            .t(
                "Аккаунт недоступен. Проверьте /limits или выберите /account.",
                "Account unavailable. Check /limits or choose /account.",
                "账号不可用。请查看 /limits 或选择 /account。",
            )
            .into());
    }
    let default = account
        .models
        .iter()
        .find(|m| m.default)
        .or_else(|| account.models.first())
        .ok_or(INVALID)?;
    let generation = Generation {
        model: chat.model.clone().unwrap_or_else(|| default.id.clone()),
        effort: if chat.model.is_some() {
            chat.effort.clone()
        } else {
            default
                .preferred
                .clone()
                .or_else(|| default.efforts.first().cloned())
        },
        service_tier: None,
    };
    if generation.check(&account).is_err() {
        return Ok(l
            .t(
                "Выберите доступную модель через /model.",
                "Choose an available model with /model.",
                "请通过 /model 选择可用模型。",
            )
            .into());
    }
    let request = Request {
        personal: false,
        helper: None,
        project: c.project.clone(),
        chat: c.chat.clone(),
        profile: c.profile.clone(),
        identity: c.identity.clone(),
        text: text.to_owned(),
        operation: Uuid::new_v4().to_string(),
        generation,
        version: account.version,
        revision: s.revision,
        fresh: false,
        subagents: false,
        max_subagents: None,
        attachments: vec![],
        context: String::new(),
        approval: None,
        review: None,
    };
    let permit = Permit {
        run: c.run.clone(),
        scope: c.scope.clone(),
        rights: policy(store, &c.project)?,
    };
    if queue::chat_guard(store, &c.chat).is_err() {
        return Ok(l
            .t(
                "Чат занят. Дождитесь окончания задачи или проверьте /tasks.",
                "Chat busy. Wait for the task to finish or check /tasks.",
                "聊天正忙。请等待任务完成或查看 /tasks。",
            )
            .into());
    }
    match background::submit_remote(store, request, permit).await {
        Ok(()) => Ok(l
            .t(
                "Запрос принят · /tasks",
                "Task accepted · /tasks",
                "任务已接受 · /tasks",
            )
            .into()),
        Err(_) => Ok(l
            .t(
                "Запуск не подтверждён. Проверьте /tasks и историю перед повтором.",
                "Start unconfirmed. Check /tasks and history before retrying.",
                "启动未确认。重试前请查看 /tasks 和历史记录。",
            )
            .into()),
    }
}
