//! Native notices are opt-in. Never include chat titles, messages or account names.
use crate::language::label;
pub(super) fn finished(ok: bool) {
    let text = if ok {
        label(
            "Background task completed",
            "Фоновая задача завершена",
            "后台任务已完成",
        )
    } else {
        label(
            "Background task failed",
            "Ошибка фоновой задачи",
            "后台任务失败",
        )
    };
    #[cfg(windows)]
    let _ = toast(text);
    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("/usr/bin/notify-send")
        .args(["--hint=boolean:suppress-sound:true", "Pult", text])
        .status();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("/usr/bin/osascript")
        .args([
            "-e",
            &format!(r#"display notification "{text}" with title "Pult""#),
        ])
        .status();
}

#[cfg(windows)]
fn toast(text: &str) -> windows::core::Result<()> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(format!(r#"<toast><visual><binding template="ToastGeneric"><text>Pult</text><text>{text}</text></binding></visual><audio silent="true"/></toast>"#)))?;
    let notifier =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("app.pult.desktop"))?;
    notifier.Show(&ToastNotification::CreateToastNotification(&xml)?)
}
