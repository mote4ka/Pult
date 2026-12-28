use std::sync::Mutex;
use tauri::{ipc::Channel, State};

#[derive(Default)]
pub struct Tray {
    available: bool,
    channel: Mutex<Option<Channel<String>>>,
}

impl Tray {
    pub fn new(available: bool) -> Self {
        Self {
            available,
            ..Self::default()
        }
    }
}

#[tauri::command]
pub fn set_winter_icon(app: tauri::AppHandle, winter: bool) {
    use tauri::Manager;
    let icon = if winter {
        tauri::include_image!("icons/winter.png")
    } else {
        tauri::include_image!("icons/128x128.png")
    };
    #[cfg(any(windows, target_os = "macos"))]
    if let Some(tray) = app.tray_by_id("pult") {
        let _ = tray.set_icon(Some(icon.clone()));
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_icon(icon);
    }
}

// The tray only opens existing views. There is no profile, context or send command.
#[tauri::command]
pub fn connect_tray(tray: State<'_, Tray>, channel: Channel<String>) -> bool {
    if !tray.available && !cfg!(target_os = "macos") {
        return false;
    }
    if let Ok(mut slot) = tray.channel.lock() {
        *slot = Some(channel);
        return tray.available;
    }
    false
}

/// Native shortcuts also work while a child WKWebView has keyboard focus.
/// Keep the standard Edit, Window, Help and application menus intact.
#[cfg(target_os = "macos")]
pub fn install_navigation(app: &tauri::AppHandle) -> tauri::Result<()> {
    use crate::language::label;
    use tauri::menu::{MenuItem, SubmenuBuilder};
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let id = "pult.navigation";
    let mut builder = SubmenuBuilder::with_id(app, id, label("Go", "Переход", "前往"));
    for (action, title, shortcut) in [
        (
            "chat",
            label("Project chat", "Чат проекта", "项目聊天"),
            "Cmd+1",
        ),
        ("accounts", label("Accounts", "Аккаунты", "账号"), "Cmd+2"),
        (
            "web",
            label("Web workspace", "Веб-чат", "网页聊天"),
            "Cmd+3",
        ),
        ("ollama", "Ollama", "Cmd+4"),
        (
            "drafts",
            label("Drafts", "Черновики", "草稿"),
            "Cmd+Shift+D",
        ),
        (
            "note",
            label("Project note", "Заметка проекта", "项目笔记"),
            "Cmd+Shift+J",
        ),
        (
            "sidebar",
            label("Toggle sidebar", "Показать или скрыть панель", "切换侧边栏"),
            "Cmd+Alt+S",
        ),
    ] {
        if matches!(action, "drafts" | "sidebar") {
            builder = builder.separator();
        }
        let item = MenuItem::with_id(app, format!("pult.{action}"), title, true, Some(shortcut))?;
        builder = builder.item(&item);
    }
    let navigation = builder.build()?;
    if let Some(previous) = menu.get(id) {
        menu.remove(&previous)?;
    }
    let index = menu.items()?.len().saturating_sub(2);
    menu.insert(&navigation, index)
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let entries = tauri::menu::MenuBuilder::new(app)
        .text(
            "show",
            crate::language::label("Show Pult", "Показать Pult", "显示 Pult"),
        )
        .text(
            "hide",
            crate::language::label("Hide window", "Скрыть окно", "隐藏窗口"),
        )
        .separator()
        .text(
            "new",
            crate::language::label("New chat", "Новый чат", "新建聊天"),
        )
        .text(
            "search",
            crate::language::label(
                "Find a chat or profile",
                "Найти чат или профиль",
                "查找聊天或配置",
            ),
        )
        .text(
            "accounts",
            crate::language::label("Accounts", "Аккаунты", "账号"),
        );
    #[cfg(target_os = "macos")]
    let entries = entries
        .text(
            "pult.web",
            crate::language::label("Web workspace", "Веб-чат", "网页聊天"),
        )
        .text("pult.ollama", "Ollama")
        .text(
            "pult.drafts",
            crate::language::label("Drafts", "Черновики", "草稿"),
        );
    entries
        .text(
            "refresh",
            crate::language::label("Refresh limits", "Обновить лимиты", "刷新额度"),
        )
        .separator()
        .text(
            "quit",
            crate::language::label("Quit Pult", "Выйти из Pult", "退出 Pult"),
        )
        .build()
}

#[cfg(any(windows, target_os = "macos"))]
pub fn install(app: &tauri::App) -> tauri::Result<()> {
    use tauri::tray::TrayIconBuilder;
    // Register once for both the app menu and the status item. The app menu
    // stays usable even when macOS cannot create a status item.
    app.on_menu_event(|app, event| dispatch(app, event.id().as_ref()));
    #[cfg(target_os = "macos")]
    let _ = install_navigation(app.handle());
    let menu = menu(app.handle())?;
    let mut icon = TrayIconBuilder::with_id("pult").menu(&menu).tooltip("Pult");
    if let Some(image) = app.default_window_icon() {
        icon = icon.icon(image.clone());
    }
    #[cfg(windows)]
    {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        icon = icon
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|icon, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                ) {
                    dispatch(icon.app_handle(), "show");
                }
            });
    }
    icon.build(app)?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn dispatch(app: &tauri::AppHandle, action: &str) {
    use tauri::Manager;
    let Some(main) = app.get_window("main") else {
        return;
    };
    #[cfg(target_os = "macos")]
    let action = action.strip_prefix("pult.").unwrap_or(action);
    match action {
        "quit" => {
            let _ = main.close();
            return;
        }
        "hide" => {
            let _ = main.hide();
            return;
        }
        "show" | "new" | "search" | "accounts" | "refresh" => {}
        #[cfg(target_os = "macos")]
        "chat" | "web" | "ollama" | "drafts" | "note" | "sidebar" => {}
        _ => return,
    }
    if action != "refresh" {
        #[cfg(target_os = "macos")]
        let _ = app.show();
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    if let Ok(slot) = tray.channel.lock() {
        if let Some(channel) = slot.as_ref() {
            let _ = channel.send(action.to_owned());
        }
    };
}
