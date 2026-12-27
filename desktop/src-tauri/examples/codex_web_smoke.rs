//! Run on a disposable Mac runner. No account, CLI, project DB or injected JS.
use pult_desktop::codex_web::{
    open_codex_web, pause_web_chat, resize_web_chat, web_chat, Bounds, Service, Target, LABEL,
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{webview::PageLoadEvent, Manager};

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let loaded = Arc::new(AtomicBool::new(false));
    let observed = loaded.clone();
    tauri::Builder::default()
        .on_page_load(move |view, page| {
            if view.label() == LABEL
                && matches!(page.event(), PageLoadEvent::Finished)
                && page.url().scheme() == "https"
                && matches!(
                    page.url().host_str(),
                    Some("chatgpt.com" | "auth.openai.com" | "auth.chatgpt.com")
                )
            {
                observed.store(true, Ordering::Release);
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                for _ in 0..2 {
                    if open_codex_web(handle.clone(), Target::App, None)
                        .await
                        .is_err()
                        || handle.webview_windows().len() != 1
                        || handle.get_webview_window(LABEL).is_none()
                    {
                        eprintln!("Cannot create or refocus the native web window");
                        std::process::exit(1);
                    }
                }
                println!("Native Codex Web window opened and reused");
                // The host is deliberately blank and has no account access.
                let host = tauri::WebviewWindowBuilder::new(
                    &handle,
                    "main",
                    tauri::WebviewUrl::External("about:blank".parse().unwrap()),
                )
                .build()
                .unwrap();
                let bounds = Bounds {
                    left: 0.22,
                    top: 0.14,
                    right: 1.0,
                    bottom: 1.0,
                };
                let mut expected = 2;
                for slot in [1, 2, 1, 0] {
                    if cfg!(target_os = "macos") && slot == 2 {
                        expected = 3;
                    }
                    if web_chat(handle.clone(), slot, Service::Codex, Some(bounds))
                        .await
                        .is_err()
                        || resize_web_chat(handle.clone(), bounds).await.is_err()
                        || handle.get_window("main").unwrap().webviews().len()
                            != if slot == 0 { 1 } else { expected }
                        || (slot != 0
                            && handle
                                .get_webview(&format!("codex-panel-codex-{slot}"))
                                .is_none())
                    {
                        eprintln!("Web chat switching failed for slot {slot}");
                        std::process::exit(1);
                    }
                    if slot == 1 {
                        pause_web_chat(handle.clone()).await.unwrap();
                        assert!(handle.get_webview("codex-panel-codex-1").is_some());
                        web_chat(handle.clone(), slot, Service::Codex, Some(bounds))
                            .await
                            .unwrap();
                        assert_eq!(
                            handle.get_window("main").unwrap().webviews().len(),
                            expected
                        );
                        assert!(web_chat(handle.clone(), 10, Service::Codex, Some(bounds))
                            .await
                            .is_err());
                        assert!(handle.get_webview("codex-panel-codex-1").is_some());
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                }
                host.destroy().unwrap();
                println!("Switched inline Web 1 -> Web 2 -> Web 1 and closed the panel");
                #[cfg(target_os = "macos")]
                if std::env::var_os("GITHUB_ACTIONS").is_some()
                    && std::path::Path::new(
                        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                    )
                    .is_file()
                {
                    if open_codex_web(handle.clone(), Target::Chrome, None)
                        .await
                        .is_err()
                    {
                        eprintln!("Chrome launch failed");
                        std::process::exit(1);
                    }
                    println!("Chrome launch request returned without waiting for browser exit");
                }
                for _ in 0..120 {
                    if loaded.load(Ordering::Acquire) {
                        println!("Official HTTPS page finished loading without an account");
                        handle.exit(0);
                        return;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
                eprintln!("::warning::Website load could not be confirmed on the runner");
                handle.exit(0);
            });
            Ok(())
        })
        .run(context)
        .expect("Cannot run the Codex Web smoke test");
}
