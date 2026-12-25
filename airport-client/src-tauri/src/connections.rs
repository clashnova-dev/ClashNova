//! Commands for the connection list and live traffic; the monitor is in nova-core.
use crate::{tray_speed::TrafficState, Core};
use nova_core::connections::{self, Interest, Monitor, Snapshot, Traffic};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};

fn window_visible(app: &tauri::AppHandle) -> bool {
    match app.get_webview_window("main") {
        Some(window) => window.is_visible().unwrap_or(true),
        // No window yet: don't spend a connection poll on a hidden launch.
        None => false,
    }
}

pub fn start(app: tauri::AppHandle, core: Arc<Mutex<Core>>) {
    let monitor = Arc::new(Mutex::new(Monitor::default()));
    let interest = Arc::new(Interest::default());
    app.manage(monitor.clone());
    app.manage(interest.clone());
    tauri::async_runtime::spawn(connections::follow(core, monitor, interest, move || {
        window_visible(&app)
    }));
}

// These two are polled every second while their page is visible. Off the main thread
// (crate::blocking) their lock waits and the snapshot clone cannot stutter the UI.
#[tauri::command]
pub async fn connection_traffic(
    state: State<'_, Arc<Mutex<Monitor>>>,
    traffic: State<'_, Arc<Mutex<TrafficState>>>,
) -> Result<Traffic, String> {
    let state = state.inner().clone();
    let traffic = traffic.inner().clone();
    crate::blocking(move || connections::traffic(&state, &traffic)).await
}

#[tauri::command]
pub fn set_connection_watch(
    state: State<Arc<Interest>>,
    kind: String,
    on: bool,
    ticket: u64,
) -> Result<(), String> {
    state.set(&kind, on, ticket)
}

#[tauri::command]
pub async fn list_connections(state: State<'_, Arc<Mutex<Monitor>>>) -> Result<Snapshot, String> {
    let state = state.inner().clone();
    crate::blocking(move || connections::list(&state)).await
}

#[tauri::command]
pub async fn application_icon(
    state: State<'_, Arc<Mutex<Monitor>>>,
    app: String,
) -> Result<Option<Vec<u8>>, String> {
    let Some(path) = connections::program_path(&state, &app)? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || nova_core::app_icons::load(&path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_connections(
    core: State<'_, Arc<Mutex<Core>>>,
    state: State<'_, Arc<Mutex<Monitor>>>,
    session: u64,
    id: Option<String>,
) -> Result<(), String> {
    connections::close(&core, &state, session, id).await
}
