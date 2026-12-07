//! The Tauri adapter layer: it exposes lan-service's `LanService` as Tauri commands.
//!
//! Files and approved text messages share device discovery and the LAN listener.
//!
//! By convention a command's arguments are single words (`task`, `dir`, `paths` and so on),
//! which keeps the frontend's camelCase from mapping ambiguously onto Rust's snake_case and
//! matches the command style the project already uses.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use lan_service::protocol::DeviceType;
use lan_service::transfer::TransferTask;
use lan_service::{IncomingDecision, LanConfig, LanError, LanEvent, LanService};

/// How much conversation history one fetch may return.
const HISTORY_LIMIT: u32 = 200;

/// The managed state: it holds the configuration and the lazily created service, whose creation
/// opens the local SQLite database.
pub struct LanTransferState {
    config: Mutex<LanConfig>,
    service: Mutex<Option<Arc<LanService>>>,
    /// Whether the event forwarder is attached. It is attached once and no more.
    started: Mutex<bool>,
}

impl LanTransferState {
    pub fn new(config: LanConfig) -> Self {
        Self {
            config: Mutex::new(config),
            service: Mutex::new(None),
            started: Mutex::new(false),
        }
    }

    /// Gets the service, creating it on first use. The lock is released inside this function, so
    /// the caller can `.await` safely.
    fn service(&self) -> Result<Arc<LanService>, LanError> {
        let mut guard = self.service.lock().expect("lan service lock");
        if let Some(svc) = guard.as_ref() {
            return Ok(svc.clone());
        }
        let config = self.config.lock().expect("lan config lock").clone();
        let svc = Arc::new(LanService::new(config)?);
        *guard = Some(svc.clone());
        Ok(svc)
    }
}

/// Detects this machine's device type. On the desktop a laptop is told from a tower by whether
/// there is a battery; anything else falls back to Desktop.
pub fn detect_device_type() -> DeviceType {
    #[cfg(target_os = "macos")]
    {
        // A Mac model name containing "Book" is a laptop: MacBook, MacBook Pro, MacBook Air.
        if let Ok(out) = std::process::Command::new("sysctl")
            .args(["-n", "hw.model"])
            .output()
        {
            if String::from_utf8_lossy(&out.stdout).contains("Book") {
                return DeviceType::Laptop;
            }
        }
        DeviceType::Desktop
    }
    #[cfg(target_os = "linux")]
    {
        // A battery device present means a laptop.
        let has_battery = std::fs::read_dir("/sys/class/power_supply")
            .map(|dir| {
                dir.flatten().any(|e| {
                    let name = e.file_name();
                    let name = name.to_string_lossy();
                    name.starts_with("BAT") || name.starts_with("CMB")
                })
            })
            .unwrap_or(false);
        if has_battery {
            DeviceType::Laptop
        } else {
            DeviceType::Desktop
        }
    }
    #[cfg(target_os = "windows")]
    {
        detect_windows_device_type()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        DeviceType::Desktop
    }
}

#[cfg(target_os = "windows")]
fn detect_windows_device_type() -> DeviceType {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    // BatteryFlag == 128 means there is no system battery, so this is a tower; anything else is
    // taken for a laptop.
    let mut status: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    if unsafe { GetSystemPowerStatus(&mut status) } != 0 {
        if status.BatteryFlag == 128 {
            return DeviceType::Desktop;
        }
        return DeviceType::Laptop;
    }
    DeviceType::Desktop
}

/// Maps a core error onto an i18n key the frontend can translate.
fn map_err(err: LanError) -> String {
    match err {
        LanError::Unimplemented(_) => "native.lanNotImplemented",
        LanError::InvalidText => "native.lanInvalidText",
        LanError::TextUnsupported => "native.lanTextUnsupported",
        LanError::Rejected => "native.lanRejected",
        _ => "native.lanError",
    }
    .to_string()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IncomingFileView {
    name: String,
    size: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IncomingRequestView {
    task_id: String,
    peer_alias: String,
    files: Vec<IncomingFileView>,
    total_size: u64,
    text: Option<String>,
}

/// Forwards the core's events to the frontend as `lan://*` events.
fn emit_event(app: &AppHandle, event: LanEvent) {
    match event {
        LanEvent::DevicesChanged(devices) => {
            let _ = app.emit("lan://devices", devices);
        }
        LanEvent::IncomingRequest {
            task_id,
            peer_alias,
            files,
            total_size,
            text,
        } => {
            let view = IncomingRequestView {
                task_id,
                peer_alias,
                files: files
                    .into_iter()
                    .map(|(name, size)| IncomingFileView { name, size })
                    .collect(),
                total_size,
                text,
            };
            let _ = app.emit("lan://incoming", view);
        }
        LanEvent::TransferChanged(task) => {
            let _ = app.emit("lan://transfer", task);
        }
        LanEvent::TextReceived(message) => {
            let _ = app.emit("lan://text", message);
        }
        LanEvent::Progress(progress) => {
            let _ = app.emit("lan://progress", progress);
        }
        LanEvent::PairRequest {
            request_id,
            peer_alias,
            peer_fingerprint,
        } => {
            let _ = app.emit(
                "lan://pair",
                PairRequestView {
                    request_id,
                    peer_alias,
                    peer_fingerprint,
                },
            );
        }
        LanEvent::SyncRequest {
            request_id,
            peer_alias,
            peer_fingerprint,
        } => {
            let _ = app.emit(
                "lan://sync",
                PairRequestView {
                    request_id,
                    peer_alias,
                    peer_fingerprint,
                },
            );
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairRequestView {
    request_id: String,
    peer_alias: String,
    peer_fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDeviceView {
    pub alias: String,
    pub fingerprint: String,
    pub device_type: DeviceType,
    pub port: u16,
    /// The private IPv4 of a physical interface on this machine, which the QR code points at.
    /// None when no interface fits.
    pub ip: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanSettingsView {
    pub alias: String,
    pub discoverable: bool,
    pub accept_incoming: bool,
    pub auto_accept_trusted: bool,
    pub default_save_dir: String,
    pub max_concurrent: u32,
}

// History records reuse lan_service::storage::HistoryRow as they are: it already serializes in
// camelCase.

fn settings_view(config: &LanConfig) -> LanSettingsView {
    LanSettingsView {
        alias: config.alias.clone(),
        discoverable: config.discoverable,
        accept_incoming: config.accept_incoming,
        auto_accept_trusted: config.auto_accept_trusted,
        default_save_dir: config.default_save_dir.to_string_lossy().into_owned(),
        max_concurrent: config.max_concurrent as u32,
    }
}

#[tauri::command]
pub async fn lan_get_local_device(
    state: State<'_, LanTransferState>,
) -> Result<LocalDeviceView, String> {
    let service = state.service().map_err(map_err)?;
    let (alias, port, device_type) = {
        let config = state.config.lock().expect("lan config lock");
        (config.alias.clone(), config.listen_port, config.device_type)
    };
    let ip = lan_service::discovery::usable_interfaces()
        .ok()
        .and_then(|ifaces| ifaces.into_iter().next())
        .map(|iface| iface.ipv4.to_string());
    Ok(LocalDeviceView {
        alias,
        fingerprint: service.fingerprint().to_string(),
        device_type,
        port,
        ip,
    })
}

/// Adds a device by address (the manual connection of LAN-001). It takes `IP` or `IP:port`,
/// fetches /info and records it.
#[tauri::command]
pub async fn lan_add_manual_device(
    state: State<'_, LanTransferState>,
    addr: String,
) -> Result<lan_service::DiscoveredDevice, String> {
    let socket = addr
        .trim()
        .parse::<std::net::SocketAddr>()
        .or_else(|_| {
            addr.trim()
                .parse::<std::net::IpAddr>()
                .map(|ip| std::net::SocketAddr::new(ip, lan_service::protocol::DEFAULT_PORT))
        })
        .map_err(|_| "native.lanInvalidAddress".to_string())?;
    state
        .service()
        .map_err(map_err)?
        .add_manual_device(socket)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_get_settings(
    state: State<'_, LanTransferState>,
) -> Result<LanSettingsView, String> {
    let mut view = {
        let config = state.config.lock().expect("lan config lock");
        settings_view(&config)
    };
    // The alias, the discoverability and the save directory come from the running service, which
    // holds the live values as persisted.
    let service = state.service().map_err(map_err)?;
    view.alias = service.alias();
    view.discoverable = service.discoverable();
    view.accept_incoming = service.accept_incoming();
    view.auto_accept_trusted = service.auto_accept_trusted();
    view.default_save_dir = service.save_directory().to_string_lossy().into_owned();
    Ok(view)
}

#[tauri::command]
pub async fn lan_update_settings(
    state: State<'_, LanTransferState>,
    settings: LanSettingsView,
) -> Result<LanSettingsView, String> {
    let service = state.service().map_err(map_err)?;
    let directory = if PathBuf::from(&settings.default_save_dir) == service.save_directory() {
        service.save_directory()
    } else {
        service
            .set_save_directory(std::path::Path::new(&settings.default_save_dir))
            .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?
    };
    // The device name and discoverability are persisted and applied to the running service at
    // once: the beacon re-announces the new name, and discovery starts or stops.
    service.set_alias(&settings.alias).await.map_err(map_err)?;
    service
        .set_discoverable(settings.discoverable)
        .await
        .map_err(map_err)?;
    service
        .set_accept_incoming(settings.accept_incoming)
        .map_err(map_err)?;
    service
        .set_auto_accept(settings.auto_accept_trusted)
        .map_err(map_err)?;
    let view = {
        let mut config = state.config.lock().expect("lan config lock");
        config.alias = settings.alias;
        config.discoverable = settings.discoverable;
        config.accept_incoming = settings.accept_incoming;
        config.auto_accept_trusted = settings.auto_accept_trusted;
        config.default_save_dir = directory;
        // The core has no runtime setter for this yet, so the concurrency only takes effect the
        // next time the service is created. The UI does not expose it at the moment.
        config.max_concurrent = settings.max_concurrent.max(1) as usize;
        settings_view(&config)
    };
    Ok(view)
}

#[tauri::command]
pub async fn lan_refresh_devices(state: State<'_, LanTransferState>) -> Result<(), String> {
    let svc = state.service().map_err(map_err)?;
    svc.refresh_devices().await.map_err(map_err)
}

/// Scans this machine's subnets over unicast TCP to find the peers multicast cannot reach,
/// because a router blocks it or because the peer has no multicast entitlement.
#[tauri::command]
pub async fn lan_scan_subnet(state: State<'_, LanTransferState>) -> Result<(), String> {
    let svc = state.service().map_err(map_err)?;
    svc.scan_subnet().await.map_err(map_err)
}

#[tauri::command]
pub async fn lan_list_transfers(
    state: State<'_, LanTransferState>,
) -> Result<Vec<TransferTask>, String> {
    Ok(state.service().map_err(map_err)?.transfers())
}

#[tauri::command]
pub async fn lan_send_files(
    state: State<'_, LanTransferState>,
    fingerprint: String,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    let svc = state.service().map_err(map_err)?;
    let paths = paths.into_iter().map(PathBuf::from).collect();
    svc.send_files(&fingerprint, paths).await.map_err(map_err)
}

#[tauri::command]
pub async fn lan_send_text(
    state: State<'_, LanTransferState>,
    fingerprint: String,
    text: String,
) -> Result<lan_service::storage::HistoryRow, String> {
    state
        .service()
        .map_err(map_err)?
        .send_text(&fingerprint, text)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_respond_incoming(
    state: State<'_, LanTransferState>,
    task: String,
    accept: bool,
    dir: Option<String>,
) -> Result<(), String> {
    let svc = state.service().map_err(map_err)?;
    let decision = if accept {
        IncomingDecision::Accept {
            save_dir: dir.map(PathBuf::from),
        }
    } else {
        IncomingDecision::Reject
    };
    svc.respond_incoming(&task, decision).await.map_err(map_err)
}

/// Starts a pairing with a device (LAN-007). Once it succeeds the two trust each other and
/// accept automatically.
#[tauri::command]
pub async fn lan_pair(
    state: State<'_, LanTransferState>,
    fingerprint: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .pair(&fingerprint)
        .await
        .map_err(map_err)
}

/// Answers a pairing request we received; accepting records the peer as trusted.
#[tauri::command]
pub async fn lan_respond_pair(
    state: State<'_, LanTransferState>,
    request: String,
    accept: bool,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .respond_pair(&request, accept)
        .await
        .map_err(map_err)
}

/// Pulls a config sync from a device: once the user over there confirms, its config payload
/// comes back as an opaque string.
#[tauri::command]
pub async fn lan_sync_pull(
    state: State<'_, LanTransferState>,
    fingerprint: String,
) -> Result<String, String> {
    state
        .service()
        .map_err(map_err)?
        .sync_pull(&fingerprint)
        .await
        .map_err(map_err)
}

/// Answers a config-pull request we received. Accepting passes back the config payload we have
/// collected, which completes the peer's /sync response.
#[tauri::command]
pub async fn lan_respond_sync(
    state: State<'_, LanTransferState>,
    request: String,
    accept: bool,
    payload: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .respond_sync(&request, accept, payload)
        .await
        .map_err(map_err)
}

/// Reads a device's conversation timeline: text and files, oldest first.
#[tauri::command]
pub async fn lan_get_conversation(
    state: State<'_, LanTransferState>,
    fingerprint: String,
) -> Result<Vec<lan_service::storage::HistoryRow>, String> {
    Ok(state.service().map_err(map_err)?.conversation(&fingerprint))
}

fn recorded_file_path(
    storage: &lan_service::storage::Storage,
    path: &str,
) -> Result<PathBuf, String> {
    let parsed = std::path::Path::new(path);
    if path.contains('\0')
        || !parsed.is_absolute()
        || !storage.contains_file_path(path).map_err(map_err)?
    {
        return Err("native.lanFileUnavailable".into());
    }
    Ok(parsed.to_path_buf())
}

/// Open only a file whose local path belongs to transfer history.
#[tauri::command]
pub async fn lan_open_path(
    app: AppHandle,
    state: State<'_, LanTransferState>,
    path: String,
) -> Result<(), String> {
    let storage = state.service().map_err(map_err)?.storage().clone();
    crate::blocking(move || {
        let path = recorded_file_path(&storage, &path)?
            .canonicalize()
            .map_err(|_| "native.lanFileUnavailable".to_string())?;
        if !path.is_file() {
            return Err("native.lanFileUnavailable".into());
        }
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Reveal the transferred file, or open its parent if the file has been removed.
#[tauri::command]
pub async fn lan_reveal_path(
    app: AppHandle,
    state: State<'_, LanTransferState>,
    path: String,
) -> Result<(), String> {
    let storage = state.service().map_err(map_err)?.storage().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = recorded_file_path(&storage, &path)?;
        if let Ok(file) = path.canonicalize() {
            if file.is_file() {
                return app
                    .opener()
                    .reveal_item_in_dir(file)
                    .map_err(|e| e.to_string());
            }
        }
        let parent = path
            .parent()
            .and_then(|dir| dir.canonicalize().ok())
            .filter(|dir| dir.is_dir())
            .ok_or_else(|| "native.lanFileUnavailable".to_string())?;
        app.opener()
            .open_path(parent.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes the file itself and removes its history record. This is Delete in the context menu.
#[tauri::command]
pub async fn lan_delete_file(
    state: State<'_, LanTransferState>,
    id: String,
    path: Option<String>,
) -> Result<(), String> {
    let service = state.service().map_err(map_err)?;
    if let Some(raw) = path.as_ref() {
        // Only an absolute path the transfer history recorded may be deleted. Defence in depth,
        // the same rule as open and reveal.
        let file = recorded_file_path(service.storage(), raw)?;
        // A file that is already gone is not a failure: someone may have deleted it by hand.
        if file.exists() {
            std::fs::remove_file(&file).map_err(|e| e.to_string())?;
        }
    }
    service.remove_history(&id).map_err(map_err)
}

/// Puts files on the system clipboard, which is Copy in the context menu, so they can be pasted
/// straight into Finder or Explorer. Only an absolute path the transfer history recorded may be
/// copied. Defence in depth, the same rule as open and reveal.
#[tauri::command]
pub async fn lan_copy_file_to_clipboard(
    state: State<'_, LanTransferState>,
    path: String,
) -> Result<(), String> {
    let storage = state.service().map_err(map_err)?.storage().clone();
    crate::blocking(move || {
        let file = recorded_file_path(&storage, &path)?;
        if !file.is_file() {
            return Err("native.lanFileUnavailable".to_string());
        }
        copy_file_clipboard(&file.to_string_lossy()).map_err(|e| e.to_string())
    })
    .await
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

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn run_ok(cmd: &mut std::process::Command) -> std::io::Result<()> {
    if cmd.status()?.success() {
        Ok(())
    } else {
        Err(std::io::Error::other("clipboard command failed"))
    }
}

/// Writes files to the system clipboard, on every platform.
fn copy_file_clipboard(path: &str) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let esc = path.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("set the clipboard to POSIX file \"{esc}\"");
        run_ok(std::process::Command::new("osascript").args(["-e", &script]))?;
    }
    #[cfg(target_os = "windows")]
    {
        let esc = path.replace('\'', "''");
        let script = format!("Set-Clipboard -LiteralPath '{esc}'");
        run_ok(std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::io::Write;
        let mut child = std::process::Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "text/uri-list"])
            .stdin(std::process::Stdio::piped())
            .spawn()?;
        if let Some(stdin) = child.stdin.as_mut() {
            write!(stdin, "file://{path}\n")?;
        }
        child.wait()?;
    }
    Ok(())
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
pub async fn lan_pause_transfer(
    state: State<'_, LanTransferState>,
    task: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .pause(&task)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_resume_transfer(
    state: State<'_, LanTransferState>,
    task: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .resume(&task)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_cancel_transfer(
    state: State<'_, LanTransferState>,
    task: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .cancel(&task)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_get_history(
    state: State<'_, LanTransferState>,
) -> Result<Vec<lan_service::storage::HistoryRow>, String> {
    state
        .service()
        .map_err(map_err)?
        .storage()
        .list_history(HISTORY_LIMIT)
        .map_err(map_err)
}

#[tauri::command]
pub async fn lan_clear_history(state: State<'_, LanTransferState>) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .clear_history()
        .map_err(map_err)
}

/// The trusted devices, as paired through TOFU.
#[tauri::command]
pub async fn lan_list_trusted(
    state: State<'_, LanTransferState>,
) -> Result<Vec<lan_service::storage::TrustedRow>, String> {
    Ok(state.service().map_err(map_err)?.trusted_devices())
}

/// Unpairs a device by removing it from the trusted list.
#[tauri::command]
pub async fn lan_unpair(
    state: State<'_, LanTransferState>,
    fingerprint: String,
) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .unpair(&fingerprint)
        .map_err(map_err)
}

/// Starts the receiver and discovery and forwards the core's events to the frontend, attaching
/// the forwarder once and no more. Idempotent.
///
/// Both the app's own startup ([`autostart`]) and the frontend entering the LAN page call this,
/// and the two stack idempotently: the service really starts once, and the event forwarder is
/// attached once.
pub async fn ensure_started(app: &AppHandle, state: &LanTransferState) -> Result<(), String> {
    log::info!("[lan] ensure_started: begin");
    let service = state.service().map_err(|e| {
        log::warn!("[lan] ensure_started: service() failed: {e:?}");
        map_err(e)
    })?;
    log::info!(
        "[lan] ensure_started: service ready, fingerprint={}",
        service.fingerprint()
    );
    let first = {
        let mut started = state.started.lock().expect("lan started lock");
        let was = *started;
        *started = true;
        !was
    };
    if first {
        let mut rx = service.subscribe();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(event) => emit_event(&app, event),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
        });
    }
    log::info!("[lan] ensure_started: calling service.start()");
    match service.start().await {
        Ok(()) => {
            log::info!(
                "[lan] ensure_started: start OK, local_addr={:?}",
                service.local_addr().await
            );
            Ok(())
        }
        Err(e) => {
            log::warn!("[lan] ensure_started: start failed: {e:?}");
            Err(map_err(e))
        }
    }
}

/// Brings the LAN service up with the app and keeps it there, so the receiver and multicast
/// discovery no longer wait for the LAN page to be opened. A failure only warns and never holds
/// up the app's start: entering the page later tries again.
pub fn autostart(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        log::info!("[lan] autostart: task entered");
        let state = app.state::<LanTransferState>();
        if let Err(err) = ensure_started(&app, state.inner()).await {
            log::warn!("[lan] autostart: LAN service startup failed: {err}");
        }
    });
}

/// Called when the frontend enters the LAN page. With the resident service already up this does
/// nothing.
#[tauri::command]
pub async fn lan_start(app: AppHandle, state: State<'_, LanTransferState>) -> Result<(), String> {
    ensure_started(&app, state.inner()).await
}

/// Stops the receiver and discovery.
#[tauri::command]
pub async fn lan_stop(state: State<'_, LanTransferState>) -> Result<(), String> {
    state
        .service()
        .map_err(map_err)?
        .stop()
        .await
        .map_err(map_err)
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
    state: State<'_, LanTransferState>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let service = state.service().map_err(map_err)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_directory(service.save_directory())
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
    let result = tauri::async_runtime::spawn_blocking(move || service.set_save_directory(&folder))
        .await
        .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?
        .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?;
    state
        .config
        .lock()
        .expect("lan config lock")
        .default_save_dir = result.clone();
    Ok(Some(result.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod file_action_tests {
    use super::*;
    #[test]
    fn file_actions_are_limited_to_recorded_absolute_paths() {
        let storage = lan_service::storage::Storage::in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recorded document.pdf");
        std::fs::write(&file, b"test").unwrap();
        let path = file.to_string_lossy().into_owned();
        assert!(recorded_file_path(&storage, &path).is_err());
        storage.with_conn(|conn| {
            conn.execute("INSERT INTO transfer_history (id,direction,peer_alias,peer_fingerprint,file_name,size,state,save_path) VALUES ('file','receive','peer','fp','recorded document.pdf',4,'COMPLETED',?1)", [&path])?;
            Ok(())
        }).unwrap();
        assert_eq!(recorded_file_path(&storage, &path).unwrap(), file);
        assert!(recorded_file_path(&storage, "https://example.test").is_err());
        assert!(recorded_file_path(&storage, "relative.pdf").is_err());
        assert!(recorded_file_path(&storage, &format!("{path}' OR 1=1 --")).is_err());
        storage.clear_history().unwrap();
        assert!(recorded_file_path(&storage, &path).is_err());
    }
}
