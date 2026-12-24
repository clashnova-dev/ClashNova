//! The Tauri adapter layer: it exposes the LAN service of `nova-core` as Tauri commands and
//! forwards its events as `lan://*` events.
//!
//! By convention a command's arguments are single words (`task`, `dir`, `paths` and so on),
//! which keeps the frontend's camelCase from mapping ambiguously onto Rust's snake_case and
//! matches the command style the project already uses.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use lan_service::storage::{HistoryRow, TrustedRow};
use lan_service::transfer::TransferTask;
use lan_service::DiscoveredDevice;
use nova_core::lan::{self, Lan, LanSettingsView, LocalDeviceView, Place};

#[tauri::command]
pub async fn lan_get_local_device(state: State<'_, Arc<Lan>>) -> Result<LocalDeviceView, String> {
    state.local_device()
}

#[tauri::command]
pub async fn lan_add_manual_device(
    state: State<'_, Arc<Lan>>,
    addr: String,
) -> Result<DiscoveredDevice, String> {
    state.add_manual_device(&addr).await
}

#[tauri::command]
pub async fn lan_get_settings(state: State<'_, Arc<Lan>>) -> Result<LanSettingsView, String> {
    state.settings()
}

#[tauri::command]
pub async fn lan_update_settings(
    state: State<'_, Arc<Lan>>,
    settings: LanSettingsView,
) -> Result<LanSettingsView, String> {
    state.update_settings(settings).await
}

#[tauri::command]
pub async fn lan_refresh_devices(state: State<'_, Arc<Lan>>) -> Result<(), String> {
    state.refresh_devices().await
}

#[tauri::command]
pub async fn lan_scan_subnet(state: State<'_, Arc<Lan>>) -> Result<(), String> {
    state.scan_subnet().await
}

#[tauri::command]
pub async fn lan_list_transfers(state: State<'_, Arc<Lan>>) -> Result<Vec<TransferTask>, String> {
    state.transfers()
}

#[tauri::command]
pub async fn lan_send_files(
    state: State<'_, Arc<Lan>>,
    fingerprint: String,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    state.send_files(&fingerprint, paths).await
}

#[tauri::command]
pub async fn lan_send_text(
    state: State<'_, Arc<Lan>>,
    fingerprint: String,
    text: String,
) -> Result<HistoryRow, String> {
    state.send_text(&fingerprint, text).await
}

#[tauri::command]
pub async fn lan_respond_incoming(
    state: State<'_, Arc<Lan>>,
    task: String,
    accept: bool,
    dir: Option<String>,
) -> Result<(), String> {
    state.respond_incoming(&task, accept, dir).await
}

/// Starts a pairing with a device (LAN-007).
#[tauri::command]
pub async fn lan_pair(state: State<'_, Arc<Lan>>, fingerprint: String) -> Result<(), String> {
    state.pair(&fingerprint).await
}

/// Answers a pairing request we received.
#[tauri::command]
pub async fn lan_respond_pair(
    state: State<'_, Arc<Lan>>,
    request: String,
    accept: bool,
) -> Result<(), String> {
    state.respond_pair(&request, accept).await
}

/// Pulls a config sync from a device.
#[tauri::command]
pub async fn lan_sync_pull(
    state: State<'_, Arc<Lan>>,
    fingerprint: String,
) -> Result<String, String> {
    state.sync_pull(&fingerprint).await
}

/// Answers a config-pull request we received.
#[tauri::command]
pub async fn lan_respond_sync(
    state: State<'_, Arc<Lan>>,
    request: String,
    accept: bool,
    payload: String,
) -> Result<(), String> {
    state.respond_sync(&request, accept, payload).await
}

/// Reads a device's conversation timeline.
#[tauri::command]
pub async fn lan_get_conversation(
    state: State<'_, Arc<Lan>>,
    fingerprint: String,
) -> Result<Vec<HistoryRow>, String> {
    state.conversation(&fingerprint)
}

/// Open only a file whose local path belongs to transfer history.
#[tauri::command]
pub async fn lan_open_path(
    app: AppHandle,
    state: State<'_, Arc<Lan>>,
    path: String,
) -> Result<(), String> {
    let storage = state.storage()?;
    crate::blocking(move || {
        let file = lan::file_to_open(&storage, &path)?;
        app.opener()
            .open_path(file.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Reveal the transferred file, or open its parent if the file has been removed.
#[tauri::command]
pub async fn lan_reveal_path(
    app: AppHandle,
    state: State<'_, Arc<Lan>>,
    path: String,
) -> Result<(), String> {
    let storage = state.storage()?;
    crate::blocking(move || match lan::place_to_show(&storage, &path)? {
        Place::File(file) => app
            .opener()
            .reveal_item_in_dir(file)
            .map_err(|e| e.to_string()),
        Place::Folder(folder) => app
            .opener()
            .open_path(folder.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string()),
    })
    .await
}

/// Delete in the context menu.
#[tauri::command]
pub async fn lan_delete_file(state: State<'_, Arc<Lan>>, id: String) -> Result<(), String> {
    lan::delete_record(&*state.storage()?, &id)
}

/// Puts a file on the system clipboard, which is Copy in the context menu.
#[tauri::command]
pub async fn lan_copy_file_to_clipboard(
    state: State<'_, Arc<Lan>>,
    path: String,
) -> Result<(), String> {
    let storage = state.storage()?;
    crate::blocking(move || lan::copy_file(&storage, &path)).await
}

/// Reads the file paths on the system clipboard. Paste in the context menu sends those files to
/// the peer.
#[tauri::command]
pub async fn lan_clipboard_files() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(clipboard_files)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Reads the file paths on the system clipboard, on every platform and best-effort: anything
/// that is not file content comes back empty.
fn clipboard_files() -> std::io::Result<Vec<String>> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("osascript")
            .args(["-e", "POSIX path of (the clipboard as «class furl»)"])
            .output()?;
        if !out.status.success() {
            return Ok(vec![]);
        }
        Ok(parse_lines(&out.stdout))
    }
    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "(Get-Clipboard -Format FileDropList) | ForEach-Object { $_.FullName }",
            ])
            .output()?;
        if !out.status.success() {
            return Ok(vec![]);
        }
        Ok(parse_lines(&out.stdout))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let out = std::process::Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "text/uri-list", "-o"])
            .output()?;
        if !out.status.success() {
            return Ok(vec![]);
        }
        Ok(parse_lines(&out.stdout)
            .into_iter()
            .map(|l| l.strip_prefix("file://").map(percent_decode).unwrap_or(l))
            .collect())
    }
}

fn parse_lines(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

#[cfg(all(unix, not(target_os = "macos")))]
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
pub async fn lan_pause_transfer(state: State<'_, Arc<Lan>>, task: String) -> Result<(), String> {
    state.pause(&task).await
}

#[tauri::command]
pub async fn lan_resume_transfer(state: State<'_, Arc<Lan>>, task: String) -> Result<(), String> {
    state.resume(&task).await
}

#[tauri::command]
pub async fn lan_cancel_transfer(state: State<'_, Arc<Lan>>, task: String) -> Result<(), String> {
    state.cancel(&task).await
}

#[tauri::command]
pub async fn lan_get_history(state: State<'_, Arc<Lan>>) -> Result<Vec<HistoryRow>, String> {
    state.history()
}

#[tauri::command]
pub async fn lan_clear_history(state: State<'_, Arc<Lan>>) -> Result<(), String> {
    state.clear_history()
}

/// The trusted devices, as paired through TOFU.
#[tauri::command]
pub async fn lan_list_trusted(state: State<'_, Arc<Lan>>) -> Result<Vec<TrustedRow>, String> {
    state.trusted()
}

#[tauri::command]
pub async fn lan_unpair(state: State<'_, Arc<Lan>>, fingerprint: String) -> Result<(), String> {
    state.unpair(&fingerprint)
}

/// Starts the service, forwarding its events to the frontend. Both the app's own start and the
/// frontend entering the LAN page call this; the two stack idempotently.
async fn ensure_started(app: AppHandle, lan: &Lan) -> Result<(), String> {
    lan.start(move |name, payload| {
        let _ = app.emit(name, payload);
    })
    .await
}

/// Brings the LAN service up with the app and keeps it there, so the receiver and multicast
/// discovery no longer wait for the LAN page to be opened. A failure only warns and never holds
/// up the app's start: entering the page later tries again.
pub fn autostart(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let lan = app.state::<Arc<Lan>>().inner().clone();
        if let Err(err) = ensure_started(app, &lan).await {
            log::warn!("[lan] autostart: LAN service startup failed: {err}");
        }
    });
}

#[tauri::command]
pub async fn lan_start(app: AppHandle, state: State<'_, Arc<Lan>>) -> Result<(), String> {
    ensure_started(app, &state).await
}

/// Stops the receiver and discovery.
#[tauri::command]
pub async fn lan_stop(state: State<'_, Arc<Lan>>) -> Result<(), String> {
    state.stop().await
}

/// Opens the system file picker and returns the absolute paths chosen, which is what gets sent.
#[tauri::command]
pub async fn lan_pick_files(app: AppHandle) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_files(move |files| {
        let _ = tx.send(files);
    });
    let files = rx.await.map_err(|_| "native.lanError".to_string())?;
    Ok(files
        .into_iter()
        .flatten()
        .filter_map(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// Choose and persist the LAN receive directory using the system folder picker.
#[tauri::command]
pub async fn lan_pick_save_directory(
    app: AppHandle,
    state: State<'_, Arc<Lan>>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let lan = state.inner().clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_directory(lan.save_directory()?)
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let selected = rx
        .await
        .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?;
    let Some(folder) = selected else {
        return Ok(None);
    };
    let folder = folder
        .into_path()
        .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?;
    crate::blocking(move || lan.set_save_directory(&folder).map(Some)).await
}
