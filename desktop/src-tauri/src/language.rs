use std::sync::atomic::{AtomicU8, Ordering};

const EN: u8 = 0;
const RU: u8 = 1;
const ZH: u8 = 2;
static LANGUAGE: AtomicU8 = AtomicU8::new(EN);

pub(crate) fn label(en: &'static str, ru: &'static str, zh: &'static str) -> &'static str {
    match LANGUAGE.load(Ordering::Relaxed) {
        RU => ru,
        ZH => zh,
        _ => en,
    }
}

pub(crate) fn starter_project() -> &'static str {
    label("My project", "Мой проект", "我的项目")
}

fn resolve(preference: &str, system: &str) -> u8 {
    let tag = match preference {
        "ru" | "en" | "zh-CN" => preference,
        _ => system,
    };
    match tag
        .split(['-', '_', '.', '@'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "ru" => RU,
        "zh" => ZH,
        _ => EN,
    }
}

#[tauri::command]
pub fn configure_language(_app: tauri::AppHandle, preference: String) -> String {
    let system = sys_locale::get_locale().unwrap_or_default();
    let next = resolve(&preference, &system);
    let _previous = LANGUAGE.swap(next, Ordering::Relaxed);
    #[cfg(any(windows, target_os = "macos"))]
    if _previous != next {
        if let Some(tray) = _app.tray_by_id("pult") {
            if let Ok(menu) = crate::tray::menu(&_app) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }
    system
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_language_respects_overrides_and_system_fallback() {
        assert_eq!(resolve("system", "RU_ru.UTF-8"), RU);
        assert_eq!(resolve("system", "zh-Hant-TW"), ZH);
        assert_eq!(resolve("system", "fr-FR"), EN);
        assert_eq!(resolve("unknown", "ru"), RU);
        assert_eq!(resolve("en", "zh-CN"), EN);
        assert_eq!(resolve("zh-CN", "ru"), ZH);
        assert_eq!(resolve("ru", "en-US"), RU);
    }
}
