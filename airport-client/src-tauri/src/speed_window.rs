//! TrafficMonitor-style floating speed window for Windows.
//!
//! Windows cannot show text next to a notification-area icon (`set_title` is macOS-only),
//! so the live rates get their own tiny undecorated always-on-top webview docked over the
//! taskbar's right end, simulating an embedded taskbar widget. The page itself polls
//! `connection_traffic`, remembers the position the user dragged it to, and periodically
//! re-asserts always-on-top, since a click on the taskbar (also a topmost window) would
//! otherwise push the widget underneath it. Compiled on every platform so each `cargo check`
//! covers it, but only ever created on Windows.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const LABEL: &str = "speed";
const WIDTH: f64 = 136.0;
const HEIGHT: f64 = 40.0;

/// Create, show or hide the window so it matches the "show live speed" setting.
pub fn ensure(app: &AppHandle, show: bool) {
    if !cfg!(target_os = "windows") {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let visible = window.is_visible().unwrap_or(false);
        if show && !visible {
            let _ = window.show();
        }
        if !show && visible {
            let _ = window.hide();
        }
        return;
    }
    if !show {
        return;
    }
    let Ok(window) = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("speed.html".into()))
        .title("ClashNova Speed")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .visible(false)
        .build()
    else {
        return;
    };
    position(&window);
    remember_moves(app, &window);
    let _ = window.show();
}

fn saved_position_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("speed-window.json"))
}

/// Dock the window where the user last dragged it; on the first run, at the taskbar row's
/// right end, left of the clock/tray area.
fn position(window: &tauri::WebviewWindow) {
    if let Some(path) = saved_position_path(window.app_handle()) {
        if let Ok(saved) = std::fs::read(&path) {
            if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&saved) {
                if let (Some(x), Some(y)) = (value["x"].as_i64(), value["y"].as_i64()) {
                    let _ = window
                        .set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
                    return;
                }
            }
        }
    }
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
    let x = (size.width - WIDTH - 260.0).max(0.0);
    let y = (size.height - HEIGHT - 4.0).max(0.0);
    let _ = window.set_position(tauri::LogicalPosition::new(x, y));
}

/// Persist the dragged position, debounced: Moved fires continuously during a drag, and one
/// write ~a second after the last movement is enough.
fn remember_moves(app: &AppHandle, window: &tauri::WebviewWindow) {
    let Some(path) = saved_position_path(app) else {
        return;
    };
    let pending: Arc<Mutex<Option<(i32, i32)>>> = Arc::default();
    window.on_window_event(move |event| {
        if let WindowEvent::Moved(moved) = event {
            let mut slot = pending.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let idle = slot.is_none();
            *slot = Some((moved.x, moved.y));
            drop(slot);
            if idle {
                let pending = pending.clone();
                let path = path.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(800));
                    let taken = pending
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .take();
                    if let Some((x, y)) = taken {
                        let _ = crate::storage::write_private(
                            &path,
                            format!("{{\"x\":{x},\"y\":{y}}}").as_bytes(),
                        );
                    }
                });
            }
        }
    });
}
