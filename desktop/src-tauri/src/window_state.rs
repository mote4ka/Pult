//! Remember the normal client size independently of maximize/minimize.
//! Coordinates can refer to an unplugged monitor, so center on the current one.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

const FILE: &str = "window-state.json";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
struct Geometry {
    width: f64,
    height: f64,
    maximized: bool,
}

impl Geometry {
    fn load(dir: &Path) -> Option<Self> {
        let saved: Self = serde_json::from_slice(&fs::read(dir.join(FILE)).ok()?).ok()?;
        (saved.width > 0.0 && saved.height > 0.0).then_some(saved)
    }

    fn save(self, dir: &Path) -> std::io::Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(file.as_file_mut(), &self)?;
        file.persist(dir.join(FILE))?;
        Ok(())
    }

    fn record(&mut self, size: PhysicalSize<u32>, scale: f64, maximized: bool) {
        if size.width == 0 || size.height == 0 || !scale.is_finite() || scale <= 0.0 {
            return;
        }
        self.maximized = maximized;
        if !maximized {
            self.width = f64::from(size.width) / scale;
            self.height = f64::from(size.height) / scale;
        }
    }
}

fn fit(value: f64, scale: f64, limit: u32) -> u32 {
    ((value * scale).round() as u32).clamp(1, limit.max(1))
}

fn restore(window: &WebviewWindow, saved: Geometry, minimum: (f64, f64)) -> tauri::Result<()> {
    let Some(monitor) = window
        .current_monitor()?
        .or_else(|| window.primary_monitor().ok().flatten())
    else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let inner = window.inner_size()?;
    let outer = window.outer_size()?;
    let width = area
        .size
        .width
        .saturating_sub(outer.width.saturating_sub(inner.width));
    let height = area
        .size
        .height
        .saturating_sub(outer.height.saturating_sub(inner.height));
    if width == 0 || height == 0 || !scale.is_finite() || scale <= 0.0 {
        return Ok(());
    }
    let size = PhysicalSize::new(
        fit(saved.width.max(minimum.0), scale, width),
        fit(saved.height.max(minimum.1), scale, height),
    );
    if minimum.0 * scale > f64::from(width) || minimum.1 * scale > f64::from(height) {
        window.set_min_size(Some(PhysicalSize::new(
            fit(minimum.0, scale, width),
            fit(minimum.1, scale, height),
        )))?;
    }
    window.set_size(size)?;
    window.set_position(PhysicalPosition::new(
        area.position
            .x
            .saturating_add(((width - size.width) / 2) as i32),
        area.position
            .y
            .saturating_add(((height - size.height) / 2) as i32),
    ))
}

struct Pending {
    geometry: Geometry,
    dirty: bool,
    scheduled: bool,
}

impl Pending {
    fn flush(&mut self, dir: &Path) {
        if self.dirty && self.geometry.save(dir).is_ok() {
            self.dirty = false;
        }
    }
}

// Installation can end the process without a CloseRequested event.
pub(crate) fn flush(app: &tauri::AppHandle, dir: &Path) {
    if let Some(pending) = app.try_state::<Arc<Mutex<Pending>>>() {
        if let Ok(mut state) = pending.lock() {
            state.flush(dir);
        }
    }
}

pub(crate) fn install(app: &tauri::App, dir: &Path) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(config) = app.config().app.windows.iter().find(|c| c.label == "main") else {
        return;
    };
    let saved = Geometry::load(dir).unwrap_or(Geometry {
        width: config.width,
        height: config.height,
        maximized: config.maximized,
    });
    let minimum = (
        config.min_width.unwrap_or(1.0),
        config.min_height.unwrap_or(1.0),
    );
    let _ = restore(&window, saved, minimum);
    if saved.maximized {
        let _ = window.maximize();
    }

    let pending = Arc::new(Mutex::new(Pending {
        geometry: saved,
        dirty: false,
        scheduled: false,
    }));
    app.manage(pending.clone());
    let dir = dir.to_owned();
    let main = window.clone();
    window.on_window_event(move |event| {
        let closing = matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        );
        if !closing
            && !matches!(
                event,
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
            )
        {
            return;
        }
        let sample = if !matches!(event, WindowEvent::Destroyed)
            && matches!(main.is_minimized(), Ok(false))
            && matches!(main.is_fullscreen(), Ok(false))
        {
            main.inner_size()
                .ok()
                .zip(main.scale_factor().ok())
                .zip(main.is_maximized().ok())
        } else {
            None
        };
        let Ok(mut state) = pending.lock() else {
            return;
        };
        let previous = state.geometry;
        if let Some(((size, scale), maximized)) = sample {
            state.geometry.record(size, scale, maximized);
        }
        state.dirty |= state.geometry != previous;
        if closing {
            state.flush(&dir);
        } else if state.dirty && !state.scheduled {
            state.scheduled = true;
            let pending = pending.clone();
            let dir = dir.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(450)).await;
                if let Ok(mut state) = pending.lock() {
                    state.scheduled = false;
                    state.flush(&dir);
                };
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normal() -> Geometry {
        Geometry {
            width: 1000.0,
            height: 600.0,
            maximized: false,
        }
    }

    #[test]
    fn maximizing_and_minimizing_preserve_the_normal_size() {
        let mut state = normal();
        state.record(PhysicalSize::new(1920, 1040), 1.0, true);
        state.record(PhysicalSize::new(0, 0), 1.0, false);
        assert!(state.maximized);
        assert_eq!((state.width, state.height), (1000.0, 600.0));
        state.record(PhysicalSize::new(1500, 900), 1.5, false);
        assert_eq!(state, normal());
    }

    #[test]
    fn client_size_scales_and_fits_the_current_work_area() {
        assert_eq!(fit(1000.0, 1.5, 1920), 1500);
        assert_eq!(fit(1000.0, 1.5, 1280), 1280);
        assert_eq!(fit(560.0, 2.0, 720), 720);
    }

    #[test]
    fn window_state_round_trips_and_ignores_invalid_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        assert_eq!(Geometry::load(path), None);
        normal().save(path).unwrap();
        assert_eq!(Geometry::load(path), Some(normal()));
        let mut maximized = normal();
        maximized.maximized = true;
        maximized.save(path).unwrap();
        assert_eq!(Geometry::load(path), Some(maximized));
        fs::write(path.join(FILE), b"{").unwrap();
        assert_eq!(Geometry::load(path), None);
        Geometry {
            width: -1.0,
            ..normal()
        }
        .save(path)
        .unwrap();
        assert_eq!(Geometry::load(path), None);
    }
}
