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
pub fn install(app: &tauri::App) -> tauri::Result<()> {
    use tauri::{menu::MenuBuilder, tray::TrayIconBuilder};
    let menu = MenuBuilder::new(app)
        .text("show", "Показать Пульт")
        .text("hide", "Скрыть окно")
        .separator()
        .text("new", "Новый чат")
        .text("search", "Найти чат или профиль")
        .text("accounts", "Аккаунты")
        .text("refresh", "Обновить лимиты")
        .separator()
        .text("quit", "Выйти из Пульта")
        .build()?;
    let mut icon = TrayIconBuilder::with_id("pult")
        .menu(&menu)
        .tooltip("Пульт")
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
