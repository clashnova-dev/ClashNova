//! lan-service: the core of ClashNova's LAN file transfer.
//!
//! It depends on no Tauri, so the desktop (through the src-tauri adapter layer) and mobile
//! (through FFI) both reuse it. The full design is in `docs/desktop/局域网文件传输设计.md`.
//!
//! In place: LocalSend-compatible HTTP send and receive (transport), streaming SHA-256, the
//! atomic rename of the temporary file, file names checked against traversal, the device registry
//! and adding one by hand, UDP multicast discovery (discovery), and interactive receive approval.
//! Not yet: TLS, resuming a transfer, throttling the progress events, and pausing or cancelling a
//! transfer in flight.

pub mod bonjour;
pub mod checksum;
pub mod discovery;
pub mod error;
pub mod messages;
pub mod protocol;
pub mod scan;
pub mod security;
pub mod storage;
pub mod tls;
pub mod transfer;
pub mod transport;

pub use error::{LanError, Result};

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::{broadcast, mpsc, oneshot};
use uuid::Uuid;

use protocol::{DeviceInfo, DeviceType, FileDto, TransportProtocol};
use transfer::{Direction, Progress, TransferSink, TransferState, TransferTask, TransferUpdate};

/// This machine's device details, as shown to others and broadcast over multicast.
#[derive(Debug, Clone)]
pub struct LocalDevice {
    pub alias: String,
    pub fingerprint: String,
    pub device_type: DeviceType,
    pub port: u16,
    pub protocol: TransportProtocol,
}

/// A peer device as discovered.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDevice {
    pub alias: String,
    pub fingerprint: String,
    pub address: IpAddr,
    pub port: u16,
    pub device_type: Option<DeviceType>,
    /// Whether this is a paired, trusted device.
    pub trusted: bool,
}

/// The runtime configuration. The receiving service starts and stops by it, and its lifetime is
/// independent of the proxy connection (section 6 of the design doc).
#[derive(Debug, Clone)]
pub struct LanConfig {
    pub alias: String,
    /// The app's data directory, which holds the SQLite database, the certificate and the rest.
    pub data_dir: PathBuf,
    pub listen_port: u16,
    /// Whether we are discoverable: broadcasting an announce and answering register.
    pub discoverable: bool,
    /// Whether inbound transfers are accepted.
    pub accept_incoming: bool,
    /// Whether a trusted device is accepted automatically. Off by default (LAN-007).
    pub auto_accept_trusted: bool,
    pub default_save_dir: PathBuf,
    /// How many tasks may run at once; 2 by default.
    pub max_concurrent: usize,
    /// Whether TLS is on, with a self-signed certificate pinned by fingerprint. On by default;
    /// a test may turn it off and use cleartext HTTP.
    pub use_tls: bool,
    /// This machine's device type. The caller detects it per platform and injects it; the default
    /// is Desktop.
    pub device_type: protocol::DeviceType,
}

impl LanConfig {
    pub fn new(alias: impl Into<String>, data_dir: PathBuf, default_save_dir: PathBuf) -> Self {
        Self {
            alias: alias.into(),
            data_dir,
            listen_port: protocol::DEFAULT_PORT,
            discoverable: true,
            accept_incoming: true,
            auto_accept_trusted: false,
            default_save_dir,
            max_concurrent: 2,
            use_tls: true,
            device_type: protocol::DeviceType::Desktop,
        }
    }
}

/// The events pushed up to src-tauri and on to the frontend. These are the `lan://*` Tauri events.
#[derive(Debug, Clone)]
pub enum LanEvent {
    /// The device list changed.
    DevicesChanged(Vec<DiscoveredDevice>),
    /// An incoming request arrived and is waiting to be confirmed.
    IncomingRequest {
        task_id: String,
        peer_alias: String,
        /// The (file name, size) pairs.
        files: Vec<(String, u64)>,
        total_size: u64,
        text: Option<String>,
    },
    /// A task changed state.
    TransferChanged(TransferTask),
    /// A progress update, after throttling.
    Progress(Progress),
    TextReceived(storage::HistoryRow),
    /// A peer asked to pair, and the user here has to confirm it (LAN-007).
    PairRequest {
        request_id: String,
        peer_alias: String,
        peer_fingerprint: String,
    },
    /// A peer asked to pull our config, and the user here has to decide whether to send it.
    SyncRequest {
        request_id: String,
        peer_alias: String,
        peer_fingerprint: String,
    },
}

/// What is done with an incoming request.
#[derive(Debug, Clone)]
pub enum IncomingDecision {
    Accept {
        /// Overrides the save directory; `None` uses `default_save_dir` from the configuration.
        save_dir: Option<PathBuf>,
    },
    Reject,
}

/// The interactive receive-approval policy: a prepare-upload pushes
/// [`LanEvent::IncomingRequest`] and then blocks until the layer above decides through
/// [`LanService::respond_incoming`], with a timeout.
struct InteractiveApprover {
    events_tx: broadcast::Sender<LanEvent>,
    pending: Mutex<HashMap<String, oneshot::Sender<transport::AcceptDecision>>>,
    /// Pairing requests awaiting confirmation: request_id to the channel the decision comes back on.
    pending_pairs: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    /// Config-pull requests awaiting confirmation: request_id to the channel the decision comes
    /// back on, where Some(payload) accepts and sends and None refuses.
    pending_syncs: Mutex<HashMap<String, oneshot::Sender<Option<String>>>>,
    /// Whether inbound transfers are accepted; off refuses everything. Switchable at runtime
    /// and persisted.
    accept_incoming: std::sync::atomic::AtomicBool,
    /// Whether a paired device is accepted automatically; off still asks every time. Switchable
    /// at runtime and persisted.
    auto_accept_trusted: std::sync::atomic::AtomicBool,
    /// The save directory used when a paired device is accepted automatically.
    default_save_dir: Mutex<PathBuf>,
    storage: Arc<storage::Storage>,
}

// Also removes the approval slot if the HTTP handler is canceled before its timeout.
struct ApprovalGuard<'a> {
    pending: &'a Mutex<HashMap<String, oneshot::Sender<transport::AcceptDecision>>>,
    id: String,
}
impl Drop for ApprovalGuard<'_> {
    fn drop(&mut self) {
        self.pending.lock().expect("pending lock").remove(&self.id);
    }
}

// Frees the pending slot when a pairing request is cancelled or times out.
struct PairGuard<'a> {
    pending: &'a Mutex<HashMap<String, oneshot::Sender<bool>>>,
    id: String,
}
impl Drop for PairGuard<'_> {
    fn drop(&mut self) {
        self.pending
            .lock()
            .expect("pending pairs lock")
            .remove(&self.id);
    }
}

// Frees the pending slot when a config-pull request is cancelled or times out.
struct SyncGuard<'a> {
    pending: &'a Mutex<HashMap<String, oneshot::Sender<Option<String>>>>,
    id: String,
}
impl Drop for SyncGuard<'_> {
    fn drop(&mut self) {
        self.pending
            .lock()
            .expect("pending syncs lock")
            .remove(&self.id);
    }
}

#[async_trait]
impl transport::AcceptPolicy for InteractiveApprover {
    async fn decide(
        &self,
        session_id: &str,
        sender: &DeviceInfo,
        files: &HashMap<String, FileDto>,
    ) -> transport::AcceptDecision {
        use std::sync::atomic::Ordering;
        if !self.accept_incoming.load(Ordering::SeqCst) {
            return transport::AcceptDecision::Reject;
        }
        // A text message carries little risk: from a paired peer, whose fingerprint mTLS has
        // verified, it is taken straight away with no per-message confirmation, and the
        // auto-accept-files switch does not apply to it.
        let is_text = files.len() == 1
            && files
                .values()
                .next()
                .map(|f| f.file_type == messages::TEXT_TYPE)
                .unwrap_or(false);
        if is_text
            && !sender.fingerprint.is_empty()
            && self
                .storage
                .is_trusted(&sender.fingerprint)
                .unwrap_or(false)
        {
            return transport::AcceptDecision::Accept {
                save_dir: self
                    .default_save_dir
                    .lock()
                    .expect("receive directory lock")
                    .clone(),
            };
        }
        // Paired with auto-accept on: taken straight away, no prompt. With auto-accept off it
        // still asks every time.
        if self.auto_accept_trusted.load(Ordering::SeqCst)
            && !sender.fingerprint.is_empty()
            && self
                .storage
                .is_trusted(&sender.fingerprint)
                .unwrap_or(false)
        {
            return transport::AcceptDecision::Accept {
                save_dir: self
                    .default_save_dir
                    .lock()
                    .expect("receive directory lock")
                    .clone(),
            };
        }
        // Unpaired, a third-party LocalSend say: fall back to asking every time, and record the
        // peer as trusted once accepted.
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .expect("pending lock")
            .insert(session_id.to_string(), tx);

        let _approval = ApprovalGuard {
            pending: &self.pending,
            id: session_id.into(),
        };
        let total: u64 = files.values().map(|f| f.size).sum();
        let file_list: Vec<(String, u64)> = files
            .values()
            .map(|f| (f.file_name.clone(), f.size))
            .collect();
        let _ = self.events_tx.send(LanEvent::IncomingRequest {
            task_id: session_id.to_string(),
            peer_alias: sender.alias.clone(),
            files: file_list,
            total_size: total,
            text: files
                .values()
                .next()
                .filter(|f| files.len() == 1 && f.file_type == messages::TEXT_TYPE)
                .and_then(|f| f.preview.clone()),
        });

        // Wait for the user's decision; a timeout counts as a refusal and is cleaned up.
        match tokio::time::timeout(Duration::from_secs(120), rx).await {
            Ok(Ok(decision)) => {
                // The user's acceptance is what makes the device trusted (a TOFU pairing).
                if matches!(decision, transport::AcceptDecision::Accept { .. })
                    && !sender.fingerprint.is_empty()
                {
                    let _ = self
                        .storage
                        .upsert_trusted(&sender.fingerprint, &sender.alias, None);
                }
                decision
            }
            _ => {
                self.pending
                    .lock()
                    .expect("pending lock")
                    .remove(session_id);
                transport::AcceptDecision::Reject
            }
        }
    }

    /// Pairing approval: pushes [`LanEvent::PairRequest`] and blocks until the user confirms,
    /// with a timeout. Acceptance records the peer as trusted, because pairing is trust and
    /// brings auto-accept with it.
    async fn decide_pair(&self, sender: &DeviceInfo) -> bool {
        if sender.fingerprint.is_empty() {
            return false;
        }
        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending_pairs
            .lock()
            .expect("pending pairs lock")
            .insert(request_id.clone(), tx);
        let _guard = PairGuard {
            pending: &self.pending_pairs,
            id: request_id.clone(),
        };
        let _ = self.events_tx.send(LanEvent::PairRequest {
            request_id: request_id.clone(),
            peer_alias: sender.alias.clone(),
            peer_fingerprint: sender.fingerprint.clone(),
        });
        // A pairing confirmation expires after 30s, and a timeout counts as a refusal. Both ends
        // use the same window.
        match tokio::time::timeout(Duration::from_secs(30), rx).await {
            Ok(Ok(true)) => {
                let _ = self
                    .storage
                    .upsert_trusted(&sender.fingerprint, &sender.alias, None);
                true
            }
            _ => false,
        }
    }

    /// Config-pull approval: pushes [`LanEvent::SyncRequest`] and blocks until the user confirms,
    /// expiring after 30s. On acceptance the layer above returns the config payload through
    /// [`LanService::respond_sync`].
    async fn decide_sync(&self, sender: &DeviceInfo) -> Option<String> {
        if sender.fingerprint.is_empty() {
            return None;
        }
        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending_syncs
            .lock()
            .expect("pending syncs lock")
            .insert(request_id.clone(), tx);
        let _guard = SyncGuard {
            pending: &self.pending_syncs,
            id: request_id.clone(),
        };
        let _ = self.events_tx.send(LanEvent::SyncRequest {
            request_id: request_id.clone(),
            peer_alias: sender.alias.clone(),
            peer_fingerprint: sender.fingerprint.clone(),
        });
        // A config-pull confirmation expires after 30s, and a timeout counts as a refusal.
        match tokio::time::timeout(Duration::from_secs(30), rx).await {
            Ok(Ok(decision)) => decision,
            _ => None,
        }
    }
}

/// The facade of the LAN transfer service.
///
/// It holds the storage, the event channel, the device registry and the receive approval, and it
/// drives the discovery and transport subsystems. The layer above starts and stops it from the
/// discoverability and receive switches, and its lifetime is decoupled from the proxy connection
/// (sections 2 and 6 of the design doc).
pub struct LanService {
    config: LanConfig,
    /// This machine's device fingerprint: the SHA-256 of the self-signed certificate, as
    /// LocalSend's https mode defines it.
    fingerprint: String,
    identity: tls::Identity,
    events_tx: broadcast::Sender<LanEvent>,
    storage: Arc<storage::Storage>,
    approver: Arc<InteractiveApprover>,
    devices: Arc<Mutex<HashMap<String, DiscoveredDevice>>>,
    /// When each peer was last discovered, which is what the TTL eviction runs on: one that is
    /// not refreshed in time goes offline by itself.
    last_seen: Arc<Mutex<HashMap<String, std::time::Instant>>>,
    tasks: Arc<Mutex<HashMap<String, TransferTask>>>,
    transfer_tx: Mutex<Option<TransferSink>>,
    cancels: transport::CancelRegistry,
    /// The ids of send tasks being paused: this is how send_one tells a pause from a cancel.
    pausing: Mutex<HashSet<String>>,
    /// A paused send task to its (peer, file path), which is what resuming sends on from.
    paused: Mutex<HashMap<String, (DiscoveredDevice, PathBuf)>>,
    receiver: tokio::sync::Mutex<Option<transport::Receiver>>,
    beacon: tokio::sync::Mutex<Option<discovery::Beacon>>,
    /// Bonjour/DNS-SD discovery, the primary one on every platform: it registers our service and
    /// browses for peers.
    bonjour: Mutex<Option<bonjour::Bonjour>>,
    /// This machine's alias, its device name, changeable at runtime and persisted in lan_settings.
    alias: Mutex<String>,
    /// Whether we are discoverable, which is the beacon broadcast. Switchable at runtime and
    /// persisted in lan_settings.
    discoverable: std::sync::atomic::AtomicBool,
    /// The discovery channel, stored at start so restarting the beacon at runtime can reuse it.
    disc_tx: Mutex<Option<transport::DiscoverySink>>,
}

impl LanService {
    /// Creates the service: opens the local database and sets up the event channel and the
    /// receive approval. Nothing is listening yet (see [`start`](Self::start)).
    pub fn new(mut config: LanConfig) -> Result<Self> {
        let db_path = config.data_dir.join("lan-transfer.sqlite3");
        let storage = Arc::new(storage::Storage::open(&db_path)?);
        if let Some(saved) = storage.receive_directory()? {
            if !std::path::Path::new(&saved).is_absolute() || saved.contains('\0') {
                return Err(LanError::Config("Invalid saved receive directory".into()));
            }
            config.default_save_dir = PathBuf::from(saved);
        }
        // Read back the persisted device name and discoverability switch: what the settings page
        // changed wins over the default machine name and the default switch.
        if let Some(saved) = storage.setting("alias")? {
            let saved = saved.trim();
            if !saved.is_empty() {
                config.alias = saved.to_string();
            }
        }
        if let Some(saved) = storage.setting("discoverable")? {
            config.discoverable = saved != "0";
        }
        if let Some(saved) = storage.setting("accept_incoming")? {
            config.accept_incoming = saved != "0";
        }
        // Auto-accept is off by default: even a paired, trusted peer is confirmed every time to
        // begin with. Defence in depth - mTLS already binds trust to a verified certificate, and
        // this takes the default down one notch further. Turning it on persists "1".
        config.auto_accept_trusted = match storage.setting("auto_accept")? {
            Some(v) => v != "0",
            None => false,
        };
        let identity = tls::Identity::load_or_create(&config.data_dir)?;
        let (events_tx, _rx) = broadcast::channel(256);
        let approver = Arc::new(InteractiveApprover {
            events_tx: events_tx.clone(),
            pending: Mutex::new(HashMap::new()),
            pending_pairs: Mutex::new(HashMap::new()),
            pending_syncs: Mutex::new(HashMap::new()),
            accept_incoming: std::sync::atomic::AtomicBool::new(config.accept_incoming),
            auto_accept_trusted: std::sync::atomic::AtomicBool::new(config.auto_accept_trusted),
            default_save_dir: Mutex::new(config.default_save_dir.clone()),
            storage: storage.clone(),
        });
        let (alias0, discoverable0) = (config.alias.clone(), config.discoverable);
        Ok(Self {
            config,
            fingerprint: identity.fingerprint.clone(),
            identity,
            events_tx,
            storage,
            approver,
            devices: Arc::new(Mutex::new(HashMap::new())),
            last_seen: Arc::new(Mutex::new(HashMap::new())),
            tasks: Arc::new(Mutex::new(HashMap::new())),
            transfer_tx: Mutex::new(None),
            cancels: transport::cancel_registry(),
            pausing: Mutex::new(HashSet::new()),
            paused: Mutex::new(HashMap::new()),
            receiver: tokio::sync::Mutex::new(None),
            beacon: tokio::sync::Mutex::new(None),
            bonjour: Mutex::new(None),
            alias: Mutex::new(alias0),
            discoverable: std::sync::atomic::AtomicBool::new(discoverable0),
            disc_tx: Mutex::new(None),
        })
    }

    /// Subscribes to the event stream, which is what the layer above emits `lan://*` from.
    pub fn subscribe(&self) -> broadcast::Receiver<LanEvent> {
        self.events_tx.subscribe()
    }

    pub fn config(&self) -> &LanConfig {
        &self.config
    }

    pub fn storage(&self) -> &Arc<storage::Storage> {
        &self.storage
    }

    /// This machine's device fingerprint, the self-signed certificate's SHA-256.
    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    pub fn save_directory(&self) -> PathBuf {
        self.approver
            .default_save_dir
            .lock()
            .expect("receive directory lock")
            .clone()
    }

    /// Persist before exposing the new directory; already accepted transfers keep their session path.
    pub fn set_save_directory(&self, directory: &std::path::Path) -> Result<PathBuf> {
        if !directory.is_absolute() {
            return Err(LanError::Config(
                "Receive directory must be absolute".into(),
            ));
        }
        let directory = directory.canonicalize()?;
        if !directory.is_dir() {
            return Err(LanError::Config("Receive directory is not a folder".into()));
        }
        let probe = directory.join(format!(".clashnova-write-check-{}", Uuid::new_v4()));
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe)?;
        drop(file);
        std::fs::remove_file(probe)?;
        let mut current = self
            .approver
            .default_save_dir
            .lock()
            .expect("receive directory lock");
        self.storage
            .save_receive_directory(&directory.to_string_lossy())?;
        *current = directory.clone();
        Ok(directory)
    }

    /// This machine's current alias, its device name.
    pub fn alias(&self) -> String {
        self.alias.lock().expect("alias lock").clone()
    }

    /// Whether we are discoverable.
    pub fn discoverable(&self) -> bool {
        self.discoverable.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Changes the device name: validated, persisted, and announced again at once by restarting
    /// the beacon, so peers pick the new name up within 5s.
    pub async fn set_alias(&self, alias: &str) -> Result<()> {
        let alias = alias.trim();
        if alias.is_empty() || alias.chars().count() > 64 {
            return Err(LanError::Config("设备名需为 1-64 个字符".into()));
        }
        self.storage.save_setting("alias", alias)?;
        *self.alias.lock().expect("alias lock") = alias.to_string();
        self.refresh_beacon().await;
        Ok(())
    }

    /// Toggles discoverability: persisted, and the beacon starts or stops immediately.
    pub async fn set_discoverable(&self, on: bool) -> Result<()> {
        self.storage
            .save_setting("discoverable", if on { "1" } else { "0" })?;
        self.discoverable
            .store(on, std::sync::atomic::Ordering::SeqCst);
        self.refresh_beacon().await;
        Ok(())
    }

    /// Whether inbound transfers are accepted.
    pub fn accept_incoming(&self) -> bool {
        self.approver
            .accept_incoming
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Whether a paired device is accepted automatically.
    pub fn auto_accept_trusted(&self) -> bool {
        self.approver
            .auto_accept_trusted
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Toggles whether inbound transfers are accepted: persisted, and applied to the approver
    /// immediately.
    pub fn set_accept_incoming(&self, on: bool) -> Result<()> {
        self.storage
            .save_setting("accept_incoming", if on { "1" } else { "0" })?;
        self.approver
            .accept_incoming
            .store(on, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    /// Toggles auto-accept for paired devices: persisted, and applied to the approver immediately.
    pub fn set_auto_accept(&self, on: bool) -> Result<()> {
        self.storage
            .save_setting("auto_accept", if on { "1" } else { "0" })?;
        self.approver
            .auto_accept_trusted
            .store(on, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    /// Restarts discovery - Bonjour and the multicast beacon - against the current alias and
    /// discoverability: the old one stops, and if we are discoverable and the receiver is running
    /// it comes back up under the new alias, which peers pick up shortly.
    async fn refresh_beacon(&self) {
        if let Some(b) = self.bonjour.lock().expect("bonjour lock").take() {
            b.stop();
        }
        if let Some(beacon) = self.beacon.lock().await.take() {
            beacon.shutdown().await;
        }
        if self.receiver.lock().await.is_none() || !self.discoverable() {
            return;
        }
        let disc_tx = self.disc_tx.lock().expect("disc_tx lock").clone();
        let Some(disc_tx) = disc_tx else { return };
        let device = self.local_device_info();
        match bonjour::Bonjour::start(
            &device.alias,
            self.config.device_type,
            self.fingerprint(),
            self.config.listen_port,
            disc_tx.clone(),
        ) {
            Ok(b) => *self.bonjour.lock().expect("bonjour lock") = Some(b),
            Err(e) => log::warn!("Bonjour 重启失败: {e}"),
        }
        match discovery::Beacon::start(device, disc_tx).await {
            Ok(beacon) => *self.beacon.lock().await = Some(beacon),
            Err(err) => log::warn!("信标重启失败: {err}"),
        }
    }

    fn local_device_info(&self) -> DeviceInfo {
        DeviceInfo {
            alias: self.alias.lock().expect("alias lock").clone(),
            version: protocol::PROTOCOL_VERSION.to_string(),
            device_model: None,
            device_type: Some(self.config.device_type),
            fingerprint: self.fingerprint.clone(),
            port: Some(self.config.listen_port),
            protocol: Some(if self.config.use_tls {
                TransportProtocol::Https
            } else {
                TransportProtocol::Http
            }),
            download: Some(false),
        }
    }

    /// A snapshot of the devices known right now.
    pub fn devices(&self) -> Vec<DiscoveredDevice> {
        self.devices
            .lock()
            .expect("devices lock")
            .values()
            .cloned()
            .collect()
    }

    /// The local address the receiver bound, or None when it is not running.
    pub async fn local_addr(&self) -> Option<SocketAddr> {
        self.receiver.lock().await.as_ref().map(|r| r.local_addr())
    }

    /// A snapshot of the tasks in flight, meaning the ones not in a terminal state.
    pub fn transfers(&self) -> Vec<TransferTask> {
        self.tasks
            .lock()
            .expect("tasks lock")
            .values()
            .filter(|t| !t.state.is_terminal())
            .cloned()
            .collect()
    }

    /// The history, most recent first.
    pub fn history(&self) -> Vec<storage::HistoryRow> {
        self.storage.list_history(200).unwrap_or_default()
    }

    /// Empties the history.
    pub fn clear_history(&self) -> Result<()> {
        self.storage.clear_history()
    }

    /// Deletes one history record by id, file or text.
    pub fn remove_history(&self, id: &str) -> Result<()> {
        self.storage.remove_history(id).map(|_| ())
    }

    /// The trusted devices, as paired through TOFU.
    pub fn trusted_devices(&self) -> Vec<storage::TrustedRow> {
        self.storage.list_trusted().unwrap_or_default()
    }

    /// Unpairs a device by removing it from the trusted list.
    pub fn unpair(&self, fingerprint: &str) -> Result<()> {
        self.storage.remove_trusted(fingerprint)
    }

    /// Starts the receiver, cleartext HTTP, and multicast discovery. Idempotent: already running
    /// means it returns straight away.
    pub async fn start(&self) -> Result<()> {
        let mut guard = self.receiver.lock().await;
        if guard.is_some() {
            return Ok(());
        }

        // The discovery pipe: the receiver and multicast push the peers they find in here, and
        // this task is what records them in the registry and broadcasts the change.
        let (disc_tx, mut disc_rx) = mpsc::unbounded_channel::<transport::Discovered>();
        *self.disc_tx.lock().expect("disc_tx lock") = Some(disc_tx.clone());
        {
            let devices = self.devices.clone();
            let last_seen = self.last_seen.clone();
            let events = self.events_tx.clone();
            let storage = self.storage.clone();
            tokio::spawn(async move {
                while let Some(found) = disc_rx.recv().await {
                    if found.info.fingerprint.is_empty() {
                        continue;
                    }
                    last_seen
                        .lock()
                        .expect("last_seen lock")
                        .insert(found.info.fingerprint.clone(), std::time::Instant::now());
                    let dd = DiscoveredDevice {
                        alias: found.info.alias.clone(),
                        fingerprint: found.info.fingerprint.clone(),
                        address: found.addr.ip(),
                        port: found.addr.port(),
                        device_type: found.info.device_type,
                        trusted: storage.is_trusted(&found.info.fingerprint).unwrap_or(false),
                    };
                    let list = {
                        let mut reg = devices.lock().expect("devices lock");
                        reg.insert(found.info.fingerprint.clone(), dd);
                        reg.values().cloned().collect::<Vec<_>>()
                    };
                    let _ = events.send(LanEvent::DevicesChanged(list));
                }
            });
        }

        // The TTL eviction task: a peer that no discovery source has refreshed in time is dropped
        // periodically, which is how the frontend comes to show it offline on its own.
        {
            let devices = self.devices.clone();
            let last_seen = self.last_seen.clone();
            let events = self.events_tx.clone();
            tokio::spawn(async move {
                const TTL: std::time::Duration = std::time::Duration::from_secs(30);
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(10));
                loop {
                    ticker.tick().await;
                    let gone: Vec<String> = {
                        let ls = last_seen.lock().expect("last_seen lock");
                        ls.iter()
                            .filter(|(_, t)| t.elapsed() > TTL)
                            .map(|(fp, _)| fp.clone())
                            .collect()
                    };
                    if gone.is_empty() {
                        continue;
                    }
                    let list = {
                        let mut reg = devices.lock().expect("devices lock");
                        let mut ls = last_seen.lock().expect("last_seen lock");
                        for fp in &gone {
                            reg.remove(fp);
                            ls.remove(fp);
                        }
                        reg.values().cloned().collect::<Vec<_>>()
                    };
                    let _ = events.send(LanEvent::DevicesChanged(list));
                }
            });
        }

        // The keep-alive task. Passive discovery is edge-triggered: Bonjour calls back only when
        // the service list changes, and multicast may be blocked by a router, so a device that
        // simply stays online is never reported again. On TTL alone that device would be evicted
        // while it is still there, which users see as "it drops out now and then". So every period
        // (shorter than the TTL) the known devices get a light TCP liveness probe: one that answers
        // has its last_seen renewed, and only one that does not is left to the TTL. Probing known
        // devices only keeps the cost down.
        {
            let devices = self.devices.clone();
            let last_seen = self.last_seen.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(12));
                loop {
                    ticker.tick().await;
                    let snapshot: Vec<(String, SocketAddr)> = {
                        let reg = devices.lock().expect("devices lock");
                        reg.values()
                            .map(|d| (d.fingerprint.clone(), SocketAddr::from((d.address, d.port))))
                            .collect()
                    };
                    for (fp, addr) in snapshot {
                        if scan::probe(addr, std::time::Duration::from_millis(600)).await {
                            last_seen
                                .lock()
                                .expect("last_seen lock")
                                .insert(fp, std::time::Instant::now());
                        }
                    }
                }
            });
        }

        // The transfer-update pipe: the receiver reports progress and state, and this task is what
        // keeps the task table current, broadcasts the events and writes the history.
        let (transfer_tx, mut transfer_rx) = mpsc::unbounded_channel::<TransferUpdate>();
        *self.transfer_tx.lock().expect("transfer tx lock") = Some(transfer_tx.clone());
        {
            let tasks = self.tasks.clone();
            let events = self.events_tx.clone();
            let storage = self.storage.clone();
            tokio::spawn(async move {
                while let Some(update) = transfer_rx.recv().await {
                    drain_transfer_update(&tasks, &events, &storage, update);
                }
            });
        }

        let device = self.local_device_info();
        let bind = SocketAddr::from(([0, 0, 0, 0], self.config.listen_port));
        let tls = if self.config.use_tls {
            Some(tls::server_config(&self.identity).await?)
        } else {
            None
        };
        let receiver = transport::Receiver::start_with_messages(
            bind,
            self.approver.clone(),
            device.clone(),
            Some(disc_tx.clone()),
            Some(transfer_tx),
            Some(Arc::new(messages::TextInbox::new(
                self.storage.clone(),
                self.approver.clone(),
                self.events_tx.clone(),
            ))),
            tls,
            self.cancels.clone(),
        )
        .await?;
        *guard = Some(receiver);

        // Bonjour and multicast discovery, both best-effort: a failure in either leaves the
        // receiver running.
        if self.discoverable() {
            // Bonjour/DNS-SD, the primary discovery everywhere, iOS included, where it needs no
            // multicast entitlement.
            match bonjour::Bonjour::start(
                &device.alias,
                self.config.device_type,
                self.fingerprint(),
                self.config.listen_port,
                disc_tx.clone(),
            ) {
                Ok(b) => *self.bonjour.lock().expect("bonjour lock") = Some(b),
                Err(e) => log::warn!("Bonjour 发现启动失败: {e}"),
            }
            // UDP multicast, for compatibility with LocalSend proper.
            match discovery::Beacon::start(device, disc_tx).await {
                Ok(beacon) => {
                    *self.beacon.lock().await = Some(beacon);
                }
                Err(err) => {
                    log::warn!("组播发现启动失败，仅手动/HTTP 发现可用: {err}");
                }
            }
        }
        Ok(())
    }

    /// Stops the receiver and multicast discovery, releasing the port and the background tasks.
    pub async fn stop(&self) -> Result<()> {
        if let Some(b) = self.bonjour.lock().expect("bonjour lock").take() {
            b.stop();
        }
        if let Some(beacon) = self.beacon.lock().await.take() {
            beacon.shutdown().await;
        }
        if let Some(receiver) = self.receiver.lock().await.take() {
            receiver.shutdown().await;
        }
        Ok(())
    }

    /// Kicks off one active discovery: the announce goes out again and the current device list is
    /// re-emitted.
    pub async fn refresh_devices(&self) -> Result<()> {
        if let Some(beacon) = self.beacon.lock().await.as_ref() {
            let _ = beacon.announce().await;
        }
        let list = self.devices();
        let _ = self.events_tx.send(LanEvent::DevicesChanged(list));
        Ok(())
    }

    /// Adds a device by address (the manual connection of LAN-001): fetches the peer's /info and
    /// records it.
    pub async fn add_manual_device(&self, addr: SocketAddr) -> Result<DiscoveredDevice> {
        let addr = connect_addr(addr);
        let scheme = if self.config.use_tls { "https" } else { "http" };
        let url = format!("{scheme}://{addr}{}/info", protocol::API_PREFIX);
        // The first probe: over https any self-signed certificate is accepted, because reading the
        // peer's fingerprint is the whole point (TOFU).
        let info: DeviceInfo = tls::client(self.config.use_tls, None, Some(&self.identity))?
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let dd = DiscoveredDevice {
            alias: info.alias.clone(),
            fingerprint: if info.fingerprint.is_empty() {
                addr.to_string()
            } else {
                info.fingerprint.clone()
            },
            address: addr.ip(),
            port: info.port.filter(|port| *port > 0).unwrap_or(addr.port()),
            device_type: info.device_type,
            trusted: self.storage.is_trusted(&info.fingerprint).unwrap_or(false),
        };
        self.last_seen
            .lock()
            .expect("last_seen lock")
            .insert(dd.fingerprint.clone(), std::time::Instant::now());
        let list = {
            let mut reg = self.devices.lock().expect("devices lock");
            reg.insert(dd.fingerprint.clone(), dd.clone());
            reg.values().cloned().collect::<Vec<_>>()
        };
        let _ = self.events_tx.send(LanEvent::DevicesChanged(list));
        Ok(dd)
    }

    /// The unicast TCP scan backstop: it probes the hosts in each of our /24s that have
    /// `:DEFAULT_PORT` open, then fetches `/info` and records them. This is how peers are found when
    /// multicast is blocked by the network or a router, or when the peer has no multicast
    /// entitlement (iOS) - it is pure unicast and leans on no multicast at all. An open host goes
    /// through [`add_manual_device`], mTLS client certificate included.
    pub async fn scan_subnet(&self) -> Result<()> {
        use futures_util::stream::{self, StreamExt};
        let targets = scan::scan_targets(protocol::DEFAULT_PORT);
        stream::iter(targets)
            .for_each_concurrent(64, |addr| async move {
                if scan::probe(addr, std::time::Duration::from_millis(400)).await {
                    let _ = self.add_manual_device(addr).await;
                }
            })
            .await;
        Ok(())
    }

    /// Sends files to the peer with a given fingerprint and returns a task id per file. The
    /// address comes from the registry, and the task state is reported as it goes.
    pub async fn send_files(&self, fingerprint: &str, paths: Vec<PathBuf>) -> Result<Vec<String>> {
        let device = {
            let reg = self.devices.lock().expect("devices lock");
            reg.get(fingerprint).cloned()
        };
        let Some(device) = device else {
            return Err(LanError::Untrusted(fingerprint.to_string()));
        };
        let mut ids = Vec::new();
        for path in paths {
            let task_id = Uuid::new_v4().to_string();
            match self.send_one(task_id.clone(), &device, &path).await {
                Ok(()) => ids.push(task_id),
                // The user cancelled. The state already went out as a Finished(Canceled) event,
                // which the bubble shows as cancelled, so it must not be raised as an error too:
                // the frontend would turn a cancellation into "the LAN transfer failed". Skip this
                // file and carry on with the rest.
                Err(LanError::Canceled) => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(ids)
    }

    /// One file-sending task, which can be cancelled or paused. A pause keeps the (peer, path) so
    /// resuming can send on from there.
    async fn send_one(
        &self,
        task_id: String,
        device: &DiscoveredDevice,
        path: &std::path::Path,
    ) -> Result<()> {
        let addr = connect_addr(SocketAddr::new(device.address, device.port));
        let scheme = if self.config.use_tls { "https" } else { "http" };
        let base = format!("{scheme}://{addr}");
        let expected = if self.config.use_tls {
            Some(device.fingerprint.clone())
        } else {
            None
        };
        let local = self.local_device_info();
        let sink = self.transfer_tx.lock().expect("transfer tx lock").clone();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let size = tokio::fs::metadata(path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        let local_path = tokio::fs::canonicalize(path)
            .await?
            .to_string_lossy()
            .into_owned();
        let make = |state| TransferTask {
            id: task_id.clone(),
            direction: Direction::Send,
            peer_alias: device.alias.clone(),
            peer_fingerprint: device.fingerprint.clone(),
            file_name: file_name.clone(),
            size,
            state,
            save_path: Some(local_path.clone()),
        };

        let token = tokio_util::sync::CancellationToken::new();
        self.cancels
            .lock()
            .expect("cancels lock")
            .insert(task_id.clone(), token.clone());
        if let Some(sink) = &sink {
            let _ = sink.send(TransferUpdate::Started(make(TransferState::Transferring)));
        }
        let outcome = tokio::select! {
            _ = token.cancelled() => Err(LanError::Canceled),
            r = transport::send_file_with_progress(&base, &local, path, expected, sink.clone().map(|sink| (sink, task_id.clone())), Some(&self.identity)) => r,
        };
        self.cancels.lock().expect("cancels lock").remove(&task_id);

        // A cancellation that came from a pause is recorded as Paused, and what resuming needs is
        // kept.
        let paused = matches!(outcome, Err(LanError::Canceled))
            && self.pausing.lock().expect("pausing lock").remove(&task_id);
        let state = match &outcome {
            Ok(()) => TransferState::Completed,
            Err(LanError::Canceled) if paused => TransferState::Paused,
            Err(LanError::Canceled) => TransferState::Canceled,
            Err(_) => TransferState::Failed,
        };
        if let Some(sink) = &sink {
            let _ = sink.send(TransferUpdate::Finished(make(state)));
        }
        if paused {
            self.paused
                .lock()
                .expect("paused lock")
                .insert(task_id, (device.clone(), path.to_path_buf()));
            return Ok(());
        }
        outcome
    }

    pub async fn send_text(&self, fingerprint: &str, text: String) -> Result<storage::HistoryRow> {
        messages::validate_text(&text)?;
        let device = self
            .devices
            .lock()
            .expect("devices lock")
            .get(fingerprint)
            .cloned()
            .ok_or_else(|| LanError::Untrusted(fingerprint.into()))?;
        let id = Uuid::new_v4().to_string();
        let request = messages::TextRequest {
            id: id.clone(),
            info: self.local_device_info(),
            text,
        };
        let scheme = if self.config.use_tls { "https" } else { "http" };
        let addr = connect_addr(SocketAddr::new(device.address, device.port));
        let base = format!("{scheme}://{addr}");
        let expected = if self.config.use_tls {
            Some(device.fingerprint.clone())
        } else {
            None
        };
        messages::send_text(&base, &request, expected, Some(&self.identity)).await?;
        let mut row = messages::history_row(&id, "send", &device.alias, &request.text);
        row.peer_fingerprint = fingerprint.to_string();
        self.storage.insert_text(&row, fingerprint)?;
        Ok(row)
    }

    /// Disposes of an incoming request awaiting confirmation. The frontend calls this after an
    /// IncomingRequest.
    pub async fn respond_incoming(&self, task_id: &str, decision: IncomingDecision) -> Result<()> {
        let tx = self
            .approver
            .pending
            .lock()
            .expect("pending lock")
            .remove(task_id);
        let Some(tx) = tx else {
            return Err(LanError::Protocol("无此接收请求或已超时".to_string()));
        };
        let decision = match decision {
            IncomingDecision::Accept { save_dir } => transport::AcceptDecision::Accept {
                save_dir: save_dir.unwrap_or_else(|| self.save_directory()),
            },
            IncomingDecision::Reject => transport::AcceptDecision::Reject,
        };
        let _ = tx.send(decision);
        Ok(())
    }

    /// Starts a pairing with a device (LAN-007): POST /pair carries our details, and if the user
    /// on the other side accepts, the two record each other as trusted.
    pub async fn pair(&self, fingerprint: &str) -> Result<()> {
        let device = {
            let reg = self.devices.lock().expect("devices lock");
            reg.get(fingerprint).cloned()
        };
        let Some(device) = device else {
            return Err(LanError::Untrusted(fingerprint.to_string()));
        };
        let addr = connect_addr(SocketAddr::new(device.address, device.port));
        let scheme = if self.config.use_tls { "https" } else { "http" };
        let url = format!("{scheme}://{addr}{}", transport::PAIR_PATH);
        let expected = if self.config.use_tls {
            Some(device.fingerprint.clone())
        } else {
            None
        };
        let resp = tls::client(self.config.use_tls, expected, Some(&self.identity))?
            .post(url)
            .json(&self.local_device_info())
            .send()
            .await?;
        match resp.status() {
            reqwest::StatusCode::OK => {
                self.storage
                    .upsert_trusted(&device.fingerprint, &device.alias, None)?;
                let list = {
                    let mut reg = self.devices.lock().expect("devices lock");
                    if let Some(d) = reg.get_mut(fingerprint) {
                        d.trusted = true;
                    }
                    reg.values().cloned().collect::<Vec<_>>()
                };
                let _ = self.events_tx.send(LanEvent::DevicesChanged(list));
                Ok(())
            }
            reqwest::StatusCode::FORBIDDEN => Err(LanError::Rejected),
            _ => {
                resp.error_for_status()?;
                Err(LanError::Protocol("配对应答异常".into()))
            }
        }
    }

    /// Answers a pairing request we received; the frontend calls this after a PairRequest.
    /// Accepting is what records the peer as trusted.
    pub async fn respond_pair(&self, request_id: &str, accept: bool) -> Result<()> {
        let tx = self
            .approver
            .pending_pairs
            .lock()
            .expect("pending pairs lock")
            .remove(request_id);
        let Some(tx) = tx else {
            return Err(LanError::Protocol("无此配对请求或已超时".into()));
        };
        let _ = tx.send(accept);
        Ok(())
    }

    /// Answers a config-pull request we received; the frontend calls this after a SyncRequest. To
    /// accept, the layer above passes the config payload it has collected, which completes the
    /// blocked /sync response; to refuse it passes nothing, and /sync answers 403.
    pub async fn respond_sync(
        &self,
        request_id: &str,
        accept: bool,
        payload: String,
    ) -> Result<()> {
        let tx = self
            .approver
            .pending_syncs
            .lock()
            .expect("pending syncs lock")
            .remove(request_id);
        let Some(tx) = tx else {
            return Err(LanError::Protocol("无此同步请求或已超时".into()));
        };
        let _ = tx.send(if accept { Some(payload) } else { None });
        Ok(())
    }

    /// Pulls the config from a device: POST /sync carries our details, and once the user over
    /// there confirms, the config payload comes back in the response body - an opaque string the
    /// frontend collects and applies. No pairing is established.
    pub async fn sync_pull(&self, fingerprint: &str) -> Result<String> {
        let device = {
            let reg = self.devices.lock().expect("devices lock");
            reg.get(fingerprint).cloned()
        };
        let Some(device) = device else {
            return Err(LanError::Untrusted(fingerprint.to_string()));
        };
        let addr = connect_addr(SocketAddr::new(device.address, device.port));
        let scheme = if self.config.use_tls { "https" } else { "http" };
        let url = format!("{scheme}://{addr}{}", messages::SYNC_PATH);
        let expected = if self.config.use_tls {
            Some(device.fingerprint.clone())
        } else {
            None
        };
        let resp = tls::client(self.config.use_tls, expected, Some(&self.identity))?
            .post(url)
            .json(&messages::SyncRequest {
                info: self.local_device_info(),
            })
            // The client timeout is longer than the peer's 30s confirmation window, or we would
            // hang up before the user over there got to confirm.
            .timeout(Duration::from_secs(45))
            .send()
            .await?;
        match resp.status() {
            reqwest::StatusCode::OK => {
                let body: messages::SyncResponse = resp.json().await?;
                Ok(body.payload)
            }
            reqwest::StatusCode::FORBIDDEN => Err(LanError::Rejected),
            _ => {
                resp.error_for_status()?;
                Err(LanError::Protocol("同步应答异常".into()))
            }
        }
    }

    /// The conversation timeline with one device, by fingerprint: text and files merged, oldest
    /// first.
    pub fn conversation(&self, fingerprint: &str) -> Vec<storage::HistoryRow> {
        self.storage
            .list_conversation(fingerprint, 500)
            .unwrap_or_default()
    }

    /// Pauses a send in flight. The receiver's .part file is kept, so
    /// [`resume`](Self::resume) can carry on from it later.
    pub async fn pause(&self, task_id: &str) -> Result<()> {
        self.pausing
            .lock()
            .expect("pausing lock")
            .insert(task_id.to_string());
        let token = self
            .cancels
            .lock()
            .expect("cancels lock")
            .get(task_id)
            .cloned();
        match token {
            Some(token) => {
                token.cancel();
                Ok(())
            }
            None => {
                self.pausing.lock().expect("pausing lock").remove(task_id);
                Err(LanError::Protocol("无此在途任务".to_string()))
            }
        }
    }

    /// Resumes a paused send, carrying on from the offset the receiver already holds.
    pub async fn resume(&self, task_id: &str) -> Result<()> {
        let entry = self.paused.lock().expect("paused lock").remove(task_id);
        let Some((device, path)) = entry else {
            return Err(LanError::Protocol("无此暂停任务".to_string()));
        };
        self.send_one(task_id.to_string(), &device, &path).await
    }

    /// Cancels a transfer in flight, sending or receiving. Idempotent: with no such task in
    /// flight it does nothing.
    pub async fn cancel(&self, task_id: &str) -> Result<()> {
        if let Some(token) = self.cancels.lock().expect("cancels lock").get(task_id) {
            token.cancel();
        }
        Ok(())
    }
}

/// Normalises an unspecified address (0.0.0.0 or ::) to loopback, so the receiver bound on this
/// machine can be connected to.
fn connect_addr(addr: SocketAddr) -> SocketAddr {
    if addr.ip().is_unspecified() {
        SocketAddr::new(std::net::Ipv4Addr::LOCALHOST.into(), addr.port())
    } else {
        addr
    }
}

/// Handles one transfer update: keeps the task table current, broadcasts the event, and writes
/// the history once it ends.
fn drain_transfer_update(
    tasks: &Arc<Mutex<HashMap<String, TransferTask>>>,
    events: &broadcast::Sender<LanEvent>,
    storage: &Arc<storage::Storage>,
    update: TransferUpdate,
) {
    match update {
        TransferUpdate::Started(task) => {
            tasks
                .lock()
                .expect("tasks lock")
                .insert(task.id.clone(), task.clone());
            let _ = events.send(LanEvent::TransferChanged(task));
        }
        TransferUpdate::Progress {
            task_id,
            bytes_done,
            bytes_total,
        } => {
            let _ = events.send(LanEvent::Progress(Progress {
                task_id,
                bytes_done,
                bytes_total,
                speed_bps: 0,
                eta_secs: None,
            }));
        }
        TransferUpdate::Finished(task) if task.state == TransferState::Paused => {
            // Paused: it stays in the task table so it can resume, and nothing is written to the
            // history.
            tasks
                .lock()
                .expect("tasks lock")
                .insert(task.id.clone(), task.clone());
            let _ = events.send(LanEvent::TransferChanged(task));
        }
        TransferUpdate::Finished(task) => {
            tasks.lock().expect("tasks lock").remove(&task.id);
            let finished_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .ok();
            let row = storage::HistoryRow {
                id: task.id.clone(),
                direction: match task.direction {
                    Direction::Send => "send".to_string(),
                    Direction::Receive => "receive".to_string(),
                },
                peer_alias: task.peer_alias.clone(),
                peer_fingerprint: task.peer_fingerprint.clone(),
                file_name: task.file_name.clone(),
                size: task.size,
                state: task.state.as_str().to_string(),
                finished_at,
                save_path: task.save_path.clone(),
                text: None,
            };
            let _ = storage.insert_history(&row);
            let _ = events.send(LanEvent::TransferChanged(task));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{DeviceInfo, DeviceType, TransportProtocol, PROTOCOL_VERSION};

    fn peer_info(alias: &str, fp: &str) -> DeviceInfo {
        DeviceInfo {
            alias: alias.into(),
            version: PROTOCOL_VERSION.into(),
            device_model: None,
            device_type: Some(DeviceType::Desktop),
            fingerprint: fp.into(),
            port: None,
            protocol: Some(TransportProtocol::Http),
            download: None,
        }
    }

    fn make_service(dir: &std::path::Path, name: &str) -> Arc<LanService> {
        let mut config = LanConfig::new(name, dir.join("data"), dir.join("save"));
        std::fs::create_dir_all(&config.data_dir).unwrap();
        std::fs::create_dir_all(&config.default_save_dir).unwrap();
        config.listen_port = 0; // an ephemeral port, so 53317 stays free
        config.discoverable = false; // no multicast in tests: it would depend on the environment
        config.use_tls = false; // tests run over cleartext HTTP
        Arc::new(LanService::new(config).unwrap())
    }

    /// A service over real HTTPS with mTLS required, for the trust, auto-accept and pairing tests.
    /// In cleartext a peer presents no client certificate, so the verified fingerprint is empty and
    /// trust can never match. Every test that leans on a trusted peer therefore has to come through
    /// here, over TLS, and establish trust with the peer's **real** certificate fingerprint.
    fn make_service_tls(dir: &std::path::Path, name: &str) -> Arc<LanService> {
        let mut config = LanConfig::new(name, dir.join("data"), dir.join("save"));
        std::fs::create_dir_all(&config.data_dir).unwrap();
        std::fs::create_dir_all(&config.default_save_dir).unwrap();
        config.listen_port = 0;
        config.discoverable = false;
        // use_tls stays at its default, true.
        Arc::new(LanService::new(config).unwrap())
    }

    #[tokio::test]
    async fn canceled_approval_removes_its_pending_slot() {
        let dir = tempfile::tempdir().unwrap();
        let service = make_service(dir.path(), "receiver");
        let mut events = service.subscribe();
        let approver = service.approver.clone();
        let job = tokio::spawn(async move {
            transport::AcceptPolicy::decide(
                approver.as_ref(),
                "canceled-request",
                &peer_info("peer", "fp"),
                &HashMap::new(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(3), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(service
            .approver
            .pending
            .lock()
            .unwrap()
            .contains_key("canceled-request"));
        job.abort();
        let _ = job.await;
        assert!(service.approver.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn text_service_requires_approval_and_keeps_both_histories() {
        let dir = tempfile::tempdir().unwrap();
        let receiver_dir = dir.path().join("receiver");
        let sender_dir = dir.path().join("sender");
        // Under mTLS a text message carries a verified fingerprint, so this runs over real HTTPS.
        let receiver = make_service_tls(&receiver_dir, "receiver");
        let sender = make_service_tls(&sender_dir, "sender");
        receiver.start().await.unwrap();
        let peer = sender
            .add_manual_device(receiver.local_addr().await.unwrap())
            .await
            .unwrap();
        let mut events = receiver.subscribe();
        let other = receiver.clone();
        let approval = tokio::spawn(async move {
            let event = tokio::time::timeout(Duration::from_secs(3), events.recv())
                .await
                .unwrap()
                .unwrap();
            match event {
                LanEvent::IncomingRequest { task_id, text, .. } => {
                    assert_eq!(text.as_deref(), Some("hello from sender"));
                    assert!(other.history().is_empty());
                    other
                        .respond_incoming(&task_id, IncomingDecision::Accept { save_dir: None })
                        .await
                        .unwrap();
                }
                _ => panic!("expected interactive text approval"),
            }
        });
        let row = sender
            .send_text(&peer.fingerprint, "hello from sender".into())
            .await
            .unwrap();
        approval.await.unwrap();
        assert_eq!(row.direction, "send");
        assert_eq!(
            sender.history()[0].text.as_deref(),
            Some("hello from sender")
        );
        assert_eq!(receiver.history()[0].direction, "receive");
        assert_eq!(
            std::fs::read_dir(&receiver.config.default_save_dir)
                .unwrap()
                .count(),
            0
        );
        receiver.stop().await.unwrap();
    }

    #[tokio::test]
    async fn receive_directory_persists_and_applies_to_running_trusted_receives() {
        let dir = tempfile::tempdir().unwrap();
        let service = make_service_tls(&dir.path().join("recv"), "receiver");
        let original = service.save_directory();
        let next = dir.path().join("chosen folder");
        std::fs::create_dir_all(&next).unwrap();
        service.start().await.unwrap();
        service.set_save_directory(&next).unwrap();
        assert_eq!(service.save_directory(), next.canonicalize().unwrap());
        assert!(service
            .set_save_directory(&dir.path().join("missing"))
            .is_err());
        assert_eq!(service.save_directory(), next.canonicalize().unwrap());

        // Under mTLS the receiver decides trust on the verified certificate fingerprint, so what
        // has to be trusted is the sender's real identity fingerprint, not a string it claims.
        let sender = make_service_tls(&dir.path().join("send"), "sender");
        sender.start().await.unwrap();
        service
            .storage
            .upsert_trusted(sender.fingerprint(), "sender", None)
            .unwrap();
        service.set_auto_accept(true).unwrap();

        let source = dir.path().join("payload.txt");
        std::fs::write(&source, b"receive into chosen folder").unwrap();
        let dd = sender
            .add_manual_device(service.local_addr().await.unwrap())
            .await
            .unwrap();
        sender
            .send_files(&dd.fingerprint, vec![source.clone()])
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while !next.join("payload.txt").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            std::fs::read(next.join("payload.txt")).unwrap(),
            b"receive into chosen folder"
        );
        assert!(!original.join("payload.txt").exists());
        sender.stop().await.unwrap();
        service.stop().await.unwrap();
        let restored = LanService::new(service.config.clone()).unwrap();
        assert_eq!(restored.save_directory(), next.canonicalize().unwrap());
    }

    #[tokio::test]
    async fn interactive_approval_accepts_and_receives() {
        let dir = tempfile::tempdir().unwrap();
        let service = make_service_tls(&dir.path().join("recv"), "recv");
        let save_dir = service.config().default_save_dir.clone();
        service.start().await.unwrap();

        // Accept once the IncomingRequest arrives.
        let mut events = service.subscribe();
        let svc = service.clone();
        let approver = tokio::spawn(async move {
            while let Ok(ev) = events.recv().await {
                if let LanEvent::IncomingRequest { task_id, .. } = ev {
                    svc.respond_incoming(&task_id, IncomingDecision::Accept { save_dir: None })
                        .await
                        .unwrap();
                    break;
                }
            }
        });

        let sender = make_service_tls(&dir.path().join("send"), "sender");
        sender.start().await.unwrap();
        let dd = sender
            .add_manual_device(service.local_addr().await.unwrap())
            .await
            .unwrap();
        let src = dir.path().join("f.bin");
        let payload = vec![3u8; 200 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();
        sender
            .send_files(&dd.fingerprint, vec![src.clone()])
            .await
            .unwrap();

        approver.await.unwrap();
        let got = tokio::fs::read(save_dir.join("f.bin")).await.unwrap();
        assert_eq!(got, payload);

        // The history must end up with one completed receive record. The drain is async, so poll
        // for it.
        let mut rows = Vec::new();
        for _ in 0..50 {
            rows = service.history();
            if !rows.is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].direction, "receive");
        assert_eq!(rows[0].state, "COMPLETED");

        // After acceptance the sender must be recorded as trusted, TOFU on the verified
        // certificate fingerprint.
        assert!(service
            .trusted_devices()
            .iter()
            .any(|t| t.fingerprint == sender.fingerprint()));

        sender.stop().await.unwrap();
        service.stop().await.unwrap();
    }

    #[tokio::test]
    async fn send_files_resolves_manually_added_device() {
        let dir = tempfile::tempdir().unwrap();

        // The peer: a receiver that accepts everything.
        let peer_save = dir.path().join("peer-save");
        tokio::fs::create_dir_all(&peer_save).await.unwrap();
        let peer = transport::Receiver::start(
            "127.0.0.1:0".parse().unwrap(),
            Arc::new(transport::AcceptAll {
                save_dir: peer_save.clone(),
            }),
            peer_info("peer", "peer-fp"),
            None,
            None,
        )
        .await
        .unwrap();
        let peer_addr = peer.local_addr();

        // The sending LanService: add the peer by hand, then send by fingerprint.
        let service = make_service(dir.path(), "sender");
        service.start().await.unwrap();
        let dd = service.add_manual_device(peer_addr).await.unwrap();
        assert_eq!(dd.fingerprint, "peer-fp");

        let src = dir.path().join("s.bin");
        let payload = vec![9u8; 128 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();
        service
            .send_files(&dd.fingerprint, vec![src.clone()])
            .await
            .unwrap();

        let got = tokio::fs::read(peer_save.join("s.bin")).await.unwrap();
        assert_eq!(got, payload);
        tokio::time::timeout(Duration::from_secs(3), async {
            while service.history().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            service.history()[0].save_path.as_deref(),
            Some(src.canonicalize().unwrap().to_string_lossy().as_ref())
        );
        service.stop().await.unwrap();
        peer.shutdown().await;
    }

    #[tokio::test]
    async fn tls_end_to_end_pins_and_rejects_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let mut config =
            LanConfig::new("recv-tls", dir.path().join("data"), dir.path().join("save"));
        std::fs::create_dir_all(&config.data_dir).unwrap();
        std::fs::create_dir_all(&config.default_save_dir).unwrap();
        config.listen_port = 0;
        config.discoverable = false;
        // use_tls stays at its default, true: this really does run over HTTPS.
        let service = Arc::new(LanService::new(config).unwrap());
        let save_dir = service.config().default_save_dir.clone();
        let fingerprint = service.fingerprint().to_string();
        service.start().await.unwrap();
        let port = service.local_addr().await.unwrap().port();

        let mut events = service.subscribe();
        let svc = service.clone();
        let approver = tokio::spawn(async move {
            while let Ok(ev) = events.recv().await {
                if let LanEvent::IncomingRequest { task_id, .. } = ev {
                    svc.respond_incoming(&task_id, IncomingDecision::Accept { save_dir: None })
                        .await
                        .unwrap();
                    break;
                }
            }
        });

        let src = dir.path().join("f.bin");
        let payload = vec![5u8; 300 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();

        // mTLS: the sender has to present its own client certificate.
        let sender_id = tls::Identity::load_or_create(&dir.path().join("sender-id")).unwrap();

        // The right fingerprint: the HTTPS transfer succeeds.
        transport::send_file(
            &format!("https://127.0.0.1:{port}"),
            &peer_info("sender", "s-fp"),
            &src,
            Some(fingerprint.clone()),
            Some(&sender_id),
        )
        .await
        .unwrap();
        approver.await.unwrap();
        assert_eq!(
            tokio::fs::read(save_dir.join("f.bin")).await.unwrap(),
            payload
        );

        // The wrong fingerprint is refused in the TLS handshake itself, which is what proves the
        // pinning is real and not just encryption.
        let mismatch = transport::send_file(
            &format!("https://127.0.0.1:{port}"),
            &peer_info("sender", "s-fp"),
            &src,
            Some("0".repeat(64)),
            Some(&sender_id),
        )
        .await;
        assert!(mismatch.is_err());

        service.stop().await.unwrap();
    }

    /// Verifies the fix: the receiver trusts only the client certificate fingerprint the mTLS
    /// handshake verified, never the one the request body claims. An impostor that writes a trusted
    /// device's fingerprint into info.fingerprint but presents its own certificate is not accepted
    /// automatically - it falls back to interactive approval - while a genuinely trusted peer is
    /// accepted automatically as before.
    #[tokio::test]
    async fn tls_rejects_body_asserted_trusted_fingerprint_from_untrusted_cert() {
        let dir = tempfile::tempdir().unwrap();
        let recv = make_service_tls(&dir.path().join("recv"), "recv");
        recv.start().await.unwrap();
        let save_dir = recv.config().default_save_dir.clone();
        let port = recv.local_addr().await.unwrap().port();

        // The genuinely trusted sender: recv trusts its **real certificate fingerprint** and has
        // auto-accept on.
        let trusted = make_service_tls(&dir.path().join("trusted"), "trusted");
        trusted.start().await.unwrap();
        recv.storage
            .upsert_trusted(trusted.fingerprint(), "trusted", None)
            .unwrap();
        recv.set_auto_accept(true).unwrap();

        // The control: the trusted peer sends, and it is accepted and written out with no approval.
        let ok = dir.path().join("ok.bin");
        std::fs::write(&ok, b"from the real trusted peer").unwrap();
        let dd = trusted
            .add_manual_device(recv.local_addr().await.unwrap())
            .await
            .unwrap();
        trusted
            .send_files(&dd.fingerprint, vec![ok.clone()])
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while !save_dir.join("ok.bin").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("可信端应被自动接收");

        // The impostor: it presents its own certificate but claims the trusted peer's fingerprint
        // in the request body.
        let attacker_id = tls::Identity::load_or_create(&dir.path().join("attacker")).unwrap();
        assert_ne!(attacker_id.fingerprint, trusted.fingerprint());
        let evil = dir.path().join("evil.bin");
        std::fs::write(&evil, b"malware from impostor").unwrap();

        // Subscribe to the events: an IncomingRequest for the impostor is exactly the proof that
        // it was not taken as trusted and accepted automatically.
        let mut events = recv.subscribe();
        let spoofed_fp = trusted.fingerprint().to_string();
        let recv_fp = recv.fingerprint().to_string();
        let attacker = tokio::spawn(async move {
            transport::send_file(
                &format!("https://127.0.0.1:{port}"),
                &peer_info("trusted", &spoofed_fp), // claims the trusted fingerprint
                &evil,
                Some(recv_fp),
                Some(&attacker_id), // but presents the impostor's own certificate
            )
            .await
        });

        // It has to land in interactive approval, meaning it was not auto-accepted; otherwise the
        // hole is still open.
        let task_id = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(LanEvent::IncomingRequest { task_id, .. }) = events.recv().await {
                    break task_id;
                }
            }
        })
        .await
        .expect("冒充者绝不能被自动接收，必须落回人工审批");

        // Refuse it: the impostor's file must not reach the disk, and its send has to end in an
        // error.
        recv.respond_incoming(&task_id, IncomingDecision::Reject)
            .await
            .unwrap();
        assert!(attacker.await.unwrap().is_err());
        assert!(!save_dir.join("evil.bin").exists());

        trusted.stop().await.unwrap();
        recv.stop().await.unwrap();
    }

    #[tokio::test]
    async fn cancel_aborts_in_flight_send() {
        let dir = tempfile::tempdir().unwrap();
        // The receiver never answers the approval, which leaves the sender's prepare-upload
        // blocked.
        let recv = make_service(&dir.path().join("r"), "recv");
        recv.start().await.unwrap();
        let recv_port = recv.local_addr().await.unwrap().port();

        let send = make_service(&dir.path().join("s"), "send");
        send.start().await.unwrap();
        let dd = send
            .add_manual_device(format!("127.0.0.1:{recv_port}").parse().unwrap())
            .await
            .unwrap();

        let src = dir.path().join("big.bin");
        tokio::fs::write(&src, vec![1u8; 512 * 1024]).await.unwrap();

        let mut events = send.subscribe();
        let sender = send.clone();
        let fp = dd.fingerprint.clone();
        let handle = tokio::spawn(async move { sender.send_files(&fp, vec![src]).await });

        // Wait for the Started event to get the task id, then cancel the send in flight.
        let task_id = loop {
            if let Ok(LanEvent::TransferChanged(t)) = events.recv().await {
                if !t.state.is_terminal() {
                    break t.id;
                }
            }
        };
        send.cancel(&task_id).await.unwrap();

        // A user's cancellation returns cleanly and is not raised as an error, so the frontend
        // does not report a failed transfer - but a CANCELED history record is still written.
        assert!(handle.await.unwrap().is_ok());
        let mut rows = Vec::new();
        for _ in 0..50 {
            rows = send.history();
            if rows.iter().any(|r| r.state == "CANCELED") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(rows.iter().filter(|r| r.state == "CANCELED").count(), 1);

        recv.stop().await.unwrap();
        send.stop().await.unwrap();
    }

    #[tokio::test]
    async fn pause_then_resume_completes() {
        use crate::transfer::TransferState;
        use std::sync::atomic::{AtomicBool, Ordering};

        let dir = tempfile::tempdir().unwrap();
        let recv = make_service(&dir.path().join("r"), "recv");
        recv.start().await.unwrap();
        let recv_port = recv.local_addr().await.unwrap().port();
        let save_dir = recv.config().default_save_dir.clone();

        // The receiver's approval accepts only while accepting=true, which is the resume phase.
        let accepting = Arc::new(AtomicBool::new(false));
        let acc = accepting.clone();
        let mut recv_events = recv.subscribe();
        let recv2 = recv.clone();
        let approver = tokio::spawn(async move {
            while let Ok(ev) = recv_events.recv().await {
                if let LanEvent::IncomingRequest { task_id, .. } = ev {
                    if acc.load(Ordering::SeqCst) {
                        let _ = recv2
                            .respond_incoming(&task_id, IncomingDecision::Accept { save_dir: None })
                            .await;
                        break;
                    }
                }
            }
        });

        let send = make_service(&dir.path().join("s"), "send");
        send.start().await.unwrap();
        let dd = send
            .add_manual_device(format!("127.0.0.1:{recv_port}").parse().unwrap())
            .await
            .unwrap();
        let src = dir.path().join("p.bin");
        let payload = vec![4u8; 256 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();

        // Start the send, then pause it once the task id is in hand.
        let mut send_events = send.subscribe();
        let sender = send.clone();
        let fp = dd.fingerprint.clone();
        let srcp = src.clone();
        let handle = tokio::spawn(async move { sender.send_files(&fp, vec![srcp]).await });
        let task_id = loop {
            if let Ok(LanEvent::TransferChanged(t)) = send_events.recv().await {
                if !t.state.is_terminal() {
                    break t.id;
                }
            }
        };
        send.pause(&task_id).await.unwrap();
        handle.await.unwrap().unwrap(); // a pause is not an error

        // The task must be marked PAUSED and stay in the task table. The drain is async, so poll.
        let mut paused_seen = false;
        for _ in 0..50 {
            if send
                .transfers()
                .iter()
                .any(|t| t.id == task_id && t.state == TransferState::Paused)
            {
                paused_seen = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(paused_seen);

        // Resume, and it completes.
        accepting.store(true, Ordering::SeqCst);
        send.resume(&task_id).await.unwrap();
        approver.await.unwrap();
        let got = tokio::fs::read(save_dir.join("p.bin")).await.unwrap();
        assert_eq!(got, payload);
        recv.stop().await.unwrap();
        send.stop().await.unwrap();
    }

    #[tokio::test]
    async fn pairing_then_auto_accepts_and_threads_conversation() {
        let dir = tempfile::tempdir().unwrap();
        // Pairing, and auto-accept after pairing, both lean on a trusted peer, so this has to run
        // over real mTLS.
        let recv = make_service_tls(&dir.path().join("r"), "recv");
        recv.start().await.unwrap();
        let recv_port = recv.local_addr().await.unwrap().port();
        let save_dir = recv.config().default_save_dir.clone();

        let send = make_service_tls(&dir.path().join("s"), "send");
        send.start().await.unwrap();
        let peer = send
            .add_manual_device(format!("127.0.0.1:{recv_port}").parse().unwrap())
            .await
            .unwrap();
        assert!(!peer.trusted);

        // recv accepts the pairing request when it arrives.
        let mut recv_events = recv.subscribe();
        let recv2 = recv.clone();
        let pair_approver = tokio::spawn(async move {
            while let Ok(ev) = recv_events.recv().await {
                if let LanEvent::PairRequest { request_id, .. } = ev {
                    recv2.respond_pair(&request_id, true).await.unwrap();
                    break;
                }
            }
        });
        send.pair(&peer.fingerprint).await.unwrap();
        pair_approver.await.unwrap();

        // Each side now trusts the other.
        assert!(send
            .trusted_devices()
            .iter()
            .any(|t| t.fingerprint == peer.fingerprint));
        assert!(recv
            .trusted_devices()
            .iter()
            .any(|t| t.fingerprint == send.fingerprint()));

        // Sending a file after pairing: the receiver takes it automatically, with no
        // respond_incoming. auto_accept is off by default, so it is turned on explicitly here to
        // check that pairing does bring auto-accept with it.
        recv.set_auto_accept(true).unwrap();
        let src = dir.path().join("paired.bin");
        let payload = vec![8u8; 100 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();
        send.send_files(&peer.fingerprint, vec![src]).await.unwrap();
        let mut ok = false;
        for _ in 0..100 {
            if tokio::fs::try_exists(save_dir.join("paired.bin"))
                .await
                .unwrap_or(false)
            {
                ok = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(ok, "配对后文件应自动接收落盘");
        assert_eq!(
            tokio::fs::read(save_dir.join("paired.bin")).await.unwrap(),
            payload
        );

        // Conversations are threaded per device: on the send side that conversation holds one
        // send record.
        let mut conv = Vec::new();
        for _ in 0..100 {
            conv = send.conversation(&peer.fingerprint);
            if !conv.is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(conv
            .iter()
            .any(|r| r.file_name == "paired.bin" && r.direction == "send"));
        // On the recv side the conversation, keyed by send's fingerprint, holds one receive record,
        // and it carries the local save path.
        let rconv = recv.conversation(send.fingerprint());
        assert!(rconv
            .iter()
            .any(|r| r.direction == "receive" && r.save_path.is_some()));

        recv.stop().await.unwrap();
        send.stop().await.unwrap();
    }
}
