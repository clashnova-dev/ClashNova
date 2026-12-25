//! The LAN transfer service as the desktop shells use it: `lan-service`, plus the views the
//! frontend reads, its events under their `lan://*` names, and file actions that are limited to
//! the paths the transfer history recorded.
//!
//! Files and approved text messages share device discovery and the LAN listener.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use lan_service::protocol::DeviceType;
use lan_service::storage::{HistoryRow, Storage, TrustedRow};
use lan_service::transfer::TransferTask;
use lan_service::{DiscoveredDevice, IncomingDecision, LanConfig, LanError, LanEvent, LanService};

pub use lan_service::protocol::DEFAULT_PORT;

/// How much conversation history one fetch may return.
const HISTORY_LIMIT: u32 = 200;

/// The one service of the app: its configuration and the lazily created service, whose creation
/// opens the local SQLite database.
pub struct Lan {
    config: Mutex<LanConfig>,
    service: Mutex<Option<Arc<LanService>>>,
    /// Whether the event forwarder is attached. It is attached once and no more.
    forwarding: Mutex<bool>,
}

/// A file offered to this device.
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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PeerRequestView {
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

/// What "show in folder" can show: the file itself, or the folder it was in once it is gone.
#[derive(Debug, PartialEq)]
pub enum Place {
    File(PathBuf),
    Folder(PathBuf),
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

fn value(payload: &impl Serialize) -> Value {
    serde_json::to_value(payload).unwrap_or(Value::Null)
}

/// An event of the core under the name and in the shape the frontend listens for.
fn describe(event: LanEvent) -> (&'static str, Value) {
    match event {
        LanEvent::DevicesChanged(devices) => ("lan://devices", value(&devices)),
        LanEvent::IncomingRequest {
            task_id,
            peer_alias,
            files,
            total_size,
            text,
        } => (
            "lan://incoming",
            value(&IncomingRequestView {
                task_id,
                peer_alias,
                files: files
                    .into_iter()
                    .map(|(name, size)| IncomingFileView { name, size })
                    .collect(),
                total_size,
                text,
            }),
        ),
        LanEvent::TransferChanged(task) => ("lan://transfer", value(&task)),
        LanEvent::TextReceived(message) => ("lan://text", value(&message)),
        LanEvent::Progress(progress) => ("lan://progress", value(&progress)),
        LanEvent::PairRequest {
            request_id,
            peer_alias,
            peer_fingerprint,
        } => (
            "lan://pair",
            value(&PeerRequestView {
                request_id,
                peer_alias,
                peer_fingerprint,
            }),
        ),
        LanEvent::SyncRequest {
            request_id,
            peer_alias,
            peer_fingerprint,
        } => (
            "lan://sync",
            value(&PeerRequestView {
                request_id,
                peer_alias,
                peer_fingerprint,
            }),
        ),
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

impl Lan {
    /// `host` is the machine's name, which names the device to others: several devices all called
    /// "ClashNova" could not be told apart. `data_dir` holds the database and the certificate,
    /// `save_dir` is where received files go until the user picks another folder.
    pub fn new(host: &str, data_dir: PathBuf, save_dir: PathBuf, port: u16) -> Self {
        let host = host.strip_suffix(".local").unwrap_or(host).trim();
        let alias = if host.is_empty() { "ClashNova" } else { host };
        let mut config = LanConfig::new(alias, data_dir, save_dir);
        config.listen_port = port;
        config.device_type = detect_device_type();
        Self {
            config: Mutex::new(config),
            service: Mutex::new(None),
            forwarding: Mutex::new(false),
        }
    }

    /// Gets the service, creating it on first use. The lock is released inside this function, so
    /// the caller can `.await` safely.
    fn service(&self) -> Result<Arc<LanService>, String> {
        let mut guard = self.service.lock().expect("lan service lock");
        if let Some(service) = guard.as_ref() {
            return Ok(service.clone());
        }
        let config = self.config.lock().expect("lan config lock").clone();
        std::fs::create_dir_all(&config.data_dir).map_err(|_| "native.lanError".to_string())?;
        let service = Arc::new(LanService::new(config).map_err(map_err)?);
        *guard = Some(service.clone());
        Ok(service)
    }

    /// Starts the receiver and discovery, and hands every event to `emit` from then on.
    /// Idempotent: the app calls it when it launches and the LAN page when it opens; the service
    /// starts once, and only the first caller's `emit` is attached. Needs a tokio runtime.
    pub async fn start(
        &self,
        emit: impl Fn(&'static str, Value) + Send + 'static,
    ) -> Result<(), String> {
        let service = self.service().inspect_err(|e| {
            log::warn!("[lan] the service could not be created: {e}");
        })?;
        let first = !std::mem::replace(
            &mut *self.forwarding.lock().expect("lan forwarding lock"),
            true,
        );
        if first {
            let mut events = service.subscribe();
            tokio::spawn(async move {
                use tokio::sync::broadcast::error::RecvError;
                loop {
                    match events.recv().await {
                        Ok(event) => {
                            let (name, payload) = describe(event);
                            emit(name, payload);
                        }
                        Err(RecvError::Lagged(_)) => continue,
                        Err(RecvError::Closed) => break,
                    }
                }
            });
        }
        match service.start().await {
            Ok(()) => {
                log::info!(
                    "[lan] listening on {:?}, fingerprint {}",
                    service.local_addr().await,
                    service.fingerprint()
                );
                Ok(())
            }
            Err(e) => {
                log::warn!("[lan] start failed: {e:?}");
                Err(map_err(e))
            }
        }
    }

    /// Stops the receiver and discovery.
    pub async fn stop(&self) -> Result<(), String> {
        self.service()?.stop().await.map_err(map_err)
    }

    pub fn local_device(&self) -> Result<LocalDeviceView, String> {
        let service = self.service()?;
        let (alias, port, device_type) = {
            let config = self.config.lock().expect("lan config lock");
            (config.alias.clone(), config.listen_port, config.device_type)
        };
        let ip = lan_service::discovery::usable_interfaces()
            .ok()
            .and_then(|interfaces| interfaces.into_iter().next())
            .map(|interface| interface.ipv4.to_string());
        Ok(LocalDeviceView {
            alias,
            fingerprint: service.fingerprint().to_string(),
            device_type,
            port,
            ip,
        })
    }

    pub fn settings(&self) -> Result<LanSettingsView, String> {
        let mut view = {
            let config = self.config.lock().expect("lan config lock");
            settings_view(&config)
        };
        // The name, the discoverability and the save folder come from the running service, which
        // holds the live values as persisted.
        let service = self.service()?;
        view.alias = service.alias();
        view.discoverable = service.discoverable();
        view.accept_incoming = service.accept_incoming();
        view.auto_accept_trusted = service.auto_accept_trusted();
        view.default_save_dir = service.save_directory().to_string_lossy().into_owned();
        Ok(view)
    }

    pub async fn update_settings(
        &self,
        settings: LanSettingsView,
    ) -> Result<LanSettingsView, String> {
        let service = self.service()?;
        let directory = if Path::new(&settings.default_save_dir) == service.save_directory() {
            service.save_directory()
        } else {
            service
                .set_save_directory(Path::new(&settings.default_save_dir))
                .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?
        };
        // The device name and discoverability are persisted and applied to the running service
        // at once: the beacon re-announces the new name, and discovery starts or stops.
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
        let mut config = self.config.lock().expect("lan config lock");
        config.alias = settings.alias;
        config.discoverable = settings.discoverable;
        config.accept_incoming = settings.accept_incoming;
        config.auto_accept_trusted = settings.auto_accept_trusted;
        config.default_save_dir = directory;
        // The core has no runtime setter for this yet, so the concurrency only takes effect the
        // next time the service is created. The UI does not expose it at the moment.
        config.max_concurrent = settings.max_concurrent.max(1) as usize;
        Ok(settings_view(&config))
    }

    pub fn save_directory(&self) -> Result<PathBuf, String> {
        Ok(self.service()?.save_directory())
    }

    /// Persists the folder received files go to and answers it as stored. Touches the disk.
    pub fn set_save_directory(&self, folder: &Path) -> Result<String, String> {
        let stored = self
            .service()?
            .set_save_directory(folder)
            .map_err(|_| "native.lanSaveDirectoryFailed".to_string())?;
        let shown = stored.to_string_lossy().into_owned();
        self.config
            .lock()
            .expect("lan config lock")
            .default_save_dir = stored;
        Ok(shown)
    }

    /// Adds a device by address (the manual connection of LAN-001). It takes `IP` or `IP:port`,
    /// fetches /info and records it.
    pub async fn add_manual_device(&self, address: &str) -> Result<DiscoveredDevice, String> {
        let socket = address
            .trim()
            .parse::<std::net::SocketAddr>()
            .or_else(|_| {
                address
                    .trim()
                    .parse::<std::net::IpAddr>()
                    .map(|ip| std::net::SocketAddr::new(ip, DEFAULT_PORT))
            })
            .map_err(|_| "native.lanInvalidAddress".to_string())?;
        self.service()?
            .add_manual_device(socket)
            .await
            .map_err(map_err)
    }

    pub async fn refresh_devices(&self) -> Result<(), String> {
        self.service()?.refresh_devices().await.map_err(map_err)
    }

    /// Scans this machine's subnets over unicast TCP to find the peers multicast cannot reach,
    /// because a router blocks it or because the peer has no multicast entitlement.
    pub async fn scan_subnet(&self) -> Result<(), String> {
        self.service()?.scan_subnet().await.map_err(map_err)
    }

    pub fn transfers(&self) -> Result<Vec<TransferTask>, String> {
        Ok(self.service()?.transfers())
    }

    pub async fn send_files(
        &self,
        fingerprint: &str,
        paths: Vec<String>,
    ) -> Result<Vec<String>, String> {
        let paths = paths.into_iter().map(PathBuf::from).collect();
        self.service()?
            .send_files(fingerprint, paths)
            .await
            .map_err(map_err)
    }

    pub async fn send_text(&self, fingerprint: &str, text: String) -> Result<HistoryRow, String> {
        self.service()?
            .send_text(fingerprint, text)
            .await
            .map_err(map_err)
    }

    pub async fn respond_incoming(
        &self,
        task: &str,
        accept: bool,
        folder: Option<String>,
    ) -> Result<(), String> {
        let decision = if accept {
            IncomingDecision::Accept {
                save_dir: folder.map(PathBuf::from),
            }
        } else {
            IncomingDecision::Reject
        };
        self.service()?
            .respond_incoming(task, decision)
            .await
            .map_err(map_err)
    }

    /// Starts a pairing with a device (LAN-007). Once it succeeds the two trust each other and
    /// accept automatically.
    pub async fn pair(&self, fingerprint: &str) -> Result<(), String> {
        self.service()?.pair(fingerprint).await.map_err(map_err)
    }

    /// Answers a pairing request we received; accepting records the peer as trusted.
    pub async fn respond_pair(&self, request: &str, accept: bool) -> Result<(), String> {
        self.service()?
            .respond_pair(request, accept)
            .await
            .map_err(map_err)
    }

    /// Pulls a config sync from a device: once the user over there confirms, its config payload
    /// comes back as an opaque string.
    pub async fn sync_pull(&self, fingerprint: &str) -> Result<String, String> {
        self.service()?
            .sync_pull(fingerprint)
            .await
            .map_err(map_err)
    }

    /// Answers a config-pull request we received. Accepting passes back the config payload we
    /// have collected, which completes the peer's /sync response.
    pub async fn respond_sync(
        &self,
        request: &str,
        accept: bool,
        payload: String,
    ) -> Result<(), String> {
        self.service()?
            .respond_sync(request, accept, payload)
            .await
            .map_err(map_err)
    }

    /// A device's conversation timeline: text and files, oldest first.
    pub fn conversation(&self, fingerprint: &str) -> Result<Vec<HistoryRow>, String> {
        Ok(self.service()?.conversation(fingerprint))
    }

    pub fn history(&self) -> Result<Vec<HistoryRow>, String> {
        self.service()?
            .storage()
            .list_history(HISTORY_LIMIT)
            .map_err(map_err)
    }

    pub fn clear_history(&self) -> Result<(), String> {
        self.service()?.clear_history().map_err(map_err)
    }

    /// The trusted devices, as paired through TOFU.
    pub fn trusted(&self) -> Result<Vec<TrustedRow>, String> {
        Ok(self.service()?.trusted_devices())
    }

    /// Unpairs a device by removing it from the trusted list.
    pub fn unpair(&self, fingerprint: &str) -> Result<(), String> {
        self.service()?.unpair(fingerprint).map_err(map_err)
    }

    pub async fn pause(&self, task: &str) -> Result<(), String> {
        self.service()?.pause(task).await.map_err(map_err)
    }

    pub async fn resume(&self, task: &str) -> Result<(), String> {
        self.service()?.resume(task).await.map_err(map_err)
    }

    pub async fn cancel(&self, task: &str) -> Result<(), String> {
        self.service()?.cancel(task).await.map_err(map_err)
    }

    /// The transfer records, for the file actions below; they touch the disk, so a shell runs
    /// them off its UI thread.
    pub fn storage(&self) -> Result<Arc<Storage>, String> {
        Ok(self.service()?.storage().clone())
    }
}

/// `path` when it is absolute and the transfer history recorded it. Every file action goes
/// through here (defence in depth: the frontend cannot reach an arbitrary file).
fn recorded_file_path(storage: &Storage, path: &str) -> Result<PathBuf, String> {
    let parsed = Path::new(path);
    if path.contains('\0')
        || !parsed.is_absolute()
        || !storage.contains_file_path(path).map_err(map_err)?
    {
        return Err("native.lanFileUnavailable".into());
    }
    Ok(parsed.to_path_buf())
}

/// The recorded file, resolved, for opening it.
pub fn file_to_open(storage: &Storage, path: &str) -> Result<PathBuf, String> {
    let file = recorded_file_path(storage, path)?
        .canonicalize()
        .map_err(|_| "native.lanFileUnavailable".to_string())?;
    if !file.is_file() {
        return Err("native.lanFileUnavailable".into());
    }
    Ok(file)
}

/// The recorded file for "show in folder", or its folder once the file has been removed.
pub fn place_to_show(storage: &Storage, path: &str) -> Result<Place, String> {
    let path = recorded_file_path(storage, path)?;
    if let Ok(file) = path.canonicalize() {
        if file.is_file() {
            return Ok(Place::File(file));
        }
    }
    path.parent()
        .and_then(|folder| folder.canonicalize().ok())
        .filter(|folder| folder.is_dir())
        .map(Place::Folder)
        .ok_or_else(|| "native.lanFileUnavailable".to_string())
}

/// Removes one history record, and the file with it only when this machine received that file.
/// A sent record points at the user's own source file, which stays where it is. The record alone
/// decides whether a file goes too, so the frontend cannot name one.
pub fn delete_record(storage: &Storage, id: &str) -> Result<(), String> {
    if let Some(raw) = storage.received_file_path(id).map_err(map_err)? {
        let file = recorded_file_path(storage, &raw)?;
        // A file that is already gone is not a failure: someone may have deleted it by hand.
        if file.exists() {
            std::fs::remove_file(&file).map_err(|e| e.to_string())?;
        }
    }
    storage.remove_history(id).map(|_| ()).map_err(map_err)
}

/// Puts a recorded file on the system clipboard, so it can be pasted straight into Finder or
/// Explorer.
pub fn copy_file(storage: &Storage, path: &str) -> Result<(), String> {
    let file = recorded_file_path(storage, path)?;
    if !file.is_file() {
        return Err("native.lanFileUnavailable".to_string());
    }
    write_file_clipboard(&file.to_string_lossy()).map_err(|e| e.to_string())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn run_ok(command: &mut std::process::Command) -> std::io::Result<()> {
    if command.status()?.success() {
        Ok(())
    } else {
        Err(std::io::Error::other("clipboard command failed"))
    }
}

fn write_file_clipboard(path: &str) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let escaped = path.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("set the clipboard to POSIX file \"{escaped}\"");
        run_ok(std::process::Command::new("osascript").args(["-e", &script]))?;
    }
    #[cfg(target_os = "windows")]
    {
        let escaped = path.replace('\'', "''");
        let script = format!("Set-Clipboard -LiteralPath '{escaped}'");
        let mut command = std::process::Command::new("powershell");
        command.args(["-NoProfile", "-Command", &script]);
        crate::hide_console(&mut command);
        run_ok(&mut command)?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::io::Write;
        let mut child = std::process::Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "text/uri-list"])
            .stdin(std::process::Stdio::piped())
            .spawn()?;
        if let Some(stdin) = child.stdin.as_mut() {
            writeln!(stdin, "file://{path}")?;
        }
        child.wait()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(storage: &Storage, id: &str, direction: &str, file: &Path) {
        storage
            .insert_history(&HistoryRow {
                id: id.into(),
                direction: direction.into(),
                peer_alias: "peer".into(),
                peer_fingerprint: "fp".into(),
                file_name: "file".into(),
                size: 4,
                state: "COMPLETED".into(),
                finished_at: Some(1),
                save_path: Some(file.to_string_lossy().into_owned()),
                text: None,
            })
            .unwrap();
    }

    #[test]
    fn file_actions_are_limited_to_recorded_absolute_paths() {
        let storage = Storage::in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recorded document.pdf");
        std::fs::write(&file, b"test").unwrap();
        let path = file.to_string_lossy().into_owned();
        assert!(recorded_file_path(&storage, &path).is_err());
        record(&storage, "file", "receive", &file);
        assert_eq!(recorded_file_path(&storage, &path).unwrap(), file);
        assert!(recorded_file_path(&storage, "https://example.test").is_err());
        assert!(recorded_file_path(&storage, "relative.pdf").is_err());
        assert!(recorded_file_path(&storage, &format!("{path}' OR 1=1 --")).is_err());
        assert_eq!(
            place_to_show(&storage, &path).unwrap(),
            Place::File(file.canonicalize().unwrap())
        );
        // A file removed since still leads to the folder it was in, and cannot be opened.
        std::fs::remove_file(&file).unwrap();
        assert!(file_to_open(&storage, &path).is_err());
        assert_eq!(
            place_to_show(&storage, &path).unwrap(),
            Place::Folder(dir.path().canonicalize().unwrap())
        );
        storage.clear_history().unwrap();
        assert!(recorded_file_path(&storage, &path).is_err());
    }

    #[test]
    fn deleting_a_record_removes_only_a_received_file() {
        let storage = Storage::in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let received = dir.path().join("received.pdf");
        let own = dir.path().join("my own.pdf");
        std::fs::write(&received, b"test").unwrap();
        std::fs::write(&own, b"test").unwrap();
        record(&storage, "sent", "send", &own);
        record(&storage, "received", "receive", &received);
        record(&storage, "forwarded", "send", &received);

        delete_record(&storage, "sent").unwrap();
        assert!(own.exists());
        delete_record(&storage, "forwarded").unwrap();
        assert!(received.exists());
        delete_record(&storage, "received").unwrap();
        assert!(!received.exists());
        assert!(storage.list_history(10).unwrap().is_empty());
        // Nothing left to remove is not an error.
        delete_record(&storage, "received").unwrap();
    }
}
