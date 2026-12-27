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
    if !tray.available {
        return false;
    }
    if let Ok(mut slot) = tray.channel.lock() {
        *slot = Some(channel);
        return true;
    }
    false
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    tauri::menu::MenuBuilder::new(app)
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
        )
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
    let menu = menu(app.handle())?;
    let mut icon = TrayIconBuilder::with_id("pult")
        .menu(&menu)
        .tooltip("Pult")
        .on_menu_event(|app, event| {
            dispatch(app, event.id().as_ref());
        });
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
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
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
        _ => return,
    }
    if action != "refresh" {
        #[cfg(target_os = "macos")]
        let _ = app.show();
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    let tray = app.state::<Tray>();
    if let Ok(slot) = tray.channel.lock() {
        if let Some(channel) = slot.as_ref() {
            let _ = channel.send(action.to_owned());
        }
    };
}
