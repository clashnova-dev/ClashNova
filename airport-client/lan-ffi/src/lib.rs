//! The LAN transfer of the mobile app: `airport-client/lan-service`, the crate the desktop uses and
//! that speaks the same protocol as the phone's Dart implementation, behind a C interface. A host
//! sends one JSON command at a time and gets one JSON reply; events arrive on a single listener.
//!
//! What differs between the phones is discovery. Android runs the crate's own mDNS and multicast,
//! behind the host's multicast lock. iOS refuses those without an entitlement, so there the host
//! runs the system's Bonjour and reports what it resolves with the `peer` command.

use std::collections::{BTreeMap, HashMap};
use std::ffi::{c_char, c_void, CStr, CString};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use lan_service::protocol::{DeviceType, DEFAULT_PORT};
use lan_service::storage::HistoryRow;
use lan_service::transfer::TransferTask;
use lan_service::{
    DiscoveredDevice, IncomingDecision, LanConfig, LanError, LanEvent, LanService,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::runtime::Runtime;
use tokio::sync::broadcast::error::RecvError;

#[cfg(target_os = "android")]
mod android;

/// Receives a NUL terminated JSON string that is only valid during the call.
pub type Callback = unsafe extern "C" fn(context: *mut c_void, json: *const c_char);

#[derive(Clone, Copy)]
struct Sink {
    call: Callback,
    context: usize,
}

impl Sink {
    fn send(self, value: &Value) {
        // serde_json escapes control characters, so the text holds no NUL.
        let text = CString::new(value.to_string()).unwrap_or_default();
        // SAFETY: the host gave this function and context to be called with a string it copies.
        unsafe { (self.call)(self.context as *mut c_void, text.as_ptr()) }
    }
}

static LISTENER: Mutex<Option<Sink>> = Mutex::new(None);

fn emit(event: &str, payload: Value) {
    let listener = *LISTENER.lock().expect("listener lock");
    if let Some(listener) = listener {
        listener.send(&json!({ "event": event, "payload": payload }));
    }
}

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("the LAN runtime")
    })
}

/// Registers the receiver of events: `{"event": name, "payload": value}`.
///
/// # Safety
/// `listener` must stay callable with `context`, from any thread, for the life of the process.
#[no_mangle]
pub unsafe extern "C" fn nova_lan_set_listener(listener: Callback, context: *mut c_void) {
    *LISTENER.lock().expect("listener lock") = Some(Sink {
        call: listener,
        context: context as usize,
    });
}

/// Runs one command. `reply` is called exactly once, from another thread, with `{"ok": value}` or
/// `{"error": key, "detail": text}`.
///
/// # Safety
/// `request` must point to a NUL terminated string, and `reply` must be callable with `context`
/// from any thread.
#[no_mangle]
pub unsafe extern "C" fn nova_lan_invoke(
    request: *const c_char,
    reply: Callback,
    context: *mut c_void,
) {
    let reply = Sink {
        call: reply,
        context: context as usize,
    };
    // SAFETY: the caller passes a NUL terminated string.
    let request = unsafe { CStr::from_ptr(request) }
        .to_string_lossy()
        .into_owned();
    runtime().spawn(async move {
        // A task of its own, so a panic answers the call instead of leaving it waiting.
        let outcome = tokio::spawn(async move { run(&request).await }).await;
        reply.send(&match outcome {
            Ok(Ok(value)) => json!({ "ok": value }),
            Ok(Err(failure)) => json!({ "error": failure.key, "detail": failure.detail }),
            Err(panic) => json!({ "error": "msg.lanError", "detail": panic.to_string() }),
        });
    });
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "cmd",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Start {
        data_dir: PathBuf,
        save_dir: PathBuf,
        alias: String,
        tablet: bool,
    },
    Settings,
    Devices,
    Trusted,
    SetAlias {
        alias: String,
    },
    SetDiscoverable {
        on: bool,
    },
    SetAcceptIncoming {
        on: bool,
    },
    SetAutoAccept {
        on: bool,
    },
    /// A device typed in as `host` or `host:port`.
    AddDevice {
        address: String,
    },
    /// A device read from its QR code: reached, checked against the code and paired.
    ConnectByQr {
        ip: String,
        port: u16,
        fingerprint: String,
    },
    /// A service the host's Bonjour resolved.
    Peer {
        host: String,
        port: u16,
    },
    Scan,
    Pair {
        fingerprint: String,
    },
    RespondPair {
        id: String,
        accept: bool,
    },
    Unpair {
        fingerprint: String,
    },
    RespondIncoming {
        id: String,
        accept: bool,
    },
    SendText {
        fingerprint: String,
        text: String,
    },
    SendFile {
        fingerprint: String,
        path: PathBuf,
    },
    Conversation {
        fingerprint: String,
    },
    Remove {
        id: String,
    },
    SyncPull {
        fingerprint: String,
    },
    RespondSync {
        id: String,
        accept: bool,
        payload: String,
    },
    /// What this device's QR code carries, null without a private network address.
    MyQr,
}

#[derive(Debug)]
struct Failure {
    key: &'static str,
    detail: String,
}

impl Failure {
    fn new(key: &'static str, detail: impl ToString) -> Self {
        Self {
            key,
            detail: detail.to_string(),
        }
    }
}

impl From<LanError> for Failure {
    fn from(error: LanError) -> Self {
        let key = match error {
            LanError::Rejected => "msg.lanRejected",
            LanError::TextUnsupported => "msg.lanTextUnsupported",
            _ => "msg.lanError",
        };
        Self::new(key, error)
    }
}

/// The running service. `None` until `start`.
static SERVICE: tokio::sync::Mutex<Option<Arc<LanService>>> = tokio::sync::Mutex::const_new(None);

/// Who asked to pair, by request id.
static PAIRING: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// The crate records a confirmed pairing on the request's own task, after `respond_pair` returns.
/// Waits for the record, so the list read next has it.
async fn recorded(service: &LanService, fingerprint: &str) {
    for _ in 0..100 {
        if service.storage().is_trusted(fingerprint).unwrap_or(true) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn service() -> Result<Arc<LanService>, Failure> {
    SERVICE
        .lock()
        .await
        .clone()
        .ok_or_else(|| Failure::new("msg.lanError", "not started"))
}

/// Our own setting on iOS, in the crate's table under a name it does not read. The crate's own
/// switch also starts its multicast discovery, which iOS refuses without an entitlement.
const DISCOVERABLE: &str = "mobile_discoverable";

/// Whether the crate runs discovery itself; otherwise the host does.
const OWN_DISCOVERY: bool = cfg!(target_os = "android");

fn discoverable(service: &LanService) -> bool {
    if OWN_DISCOVERY {
        return service.discoverable();
    }
    service
        .storage()
        .setting(DISCOVERABLE)
        .ok()
        .flatten()
        .is_none_or(|value| value != "0")
}

fn settings(service: &LanService, port: u16) -> Value {
    json!({
        "alias": service.alias(),
        "discoverable": discoverable(service),
        "acceptIncoming": service.accept_incoming(),
        "autoAccept": service.auto_accept_trusted(),
        "fingerprint": service.fingerprint(),
        "port": port,
    })
}

fn device(device: &DiscoveredDevice) -> Value {
    json!({
        "fingerprint": device.fingerprint,
        "alias": device.alias,
        "address": device.address.to_string(),
        "port": device.port,
        "deviceType": device.device_type,
        "trusted": device.trusted,
    })
}

/// The devices around, without this one: an address typed or announced may be our own.
fn devices(service: &LanService, list: &[DiscoveredDevice]) -> Value {
    Value::Array(
        list.iter()
            .filter(|found| found.fingerprint != service.fingerprint())
            .map(device)
            .collect(),
    )
}

fn message(row: &HistoryRow) -> Value {
    json!({
        "id": row.id,
        "direction": row.direction,
        "fingerprint": row.peer_fingerprint,
        "alias": row.peer_alias,
        "fileName": row.file_name,
        "size": row.size,
        "state": row.state,
        "finishedAt": row.finished_at,
        "savePath": row.save_path,
        "text": row.text,
    })
}

fn transfer(task: &TransferTask) -> Value {
    json!({
        "id": task.id,
        "direction": task.direction,
        "fingerprint": task.peer_fingerprint,
        "fileName": task.file_name,
        "size": task.size,
        "state": task.state,
    })
}

/// Progress is reported per chunk; the screen needs far less.
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

fn forward_events(service: &Arc<LanService>) {
    let mut events = service.subscribe();
    let service = Arc::downgrade(service);
    tokio::spawn(async move {
        let mut reported: HashMap<String, Instant> = HashMap::new();
        loop {
            let event = match events.recv().await {
                Ok(event) => event,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            };
            let Some(service) = service.upgrade() else {
                break;
            };
            match event {
                LanEvent::DevicesChanged(list) => emit("devices", devices(&service, &list)),
                LanEvent::IncomingRequest {
                    task_id,
                    peer_alias,
                    files,
                    text,
                    ..
                } => emit(
                    "incoming",
                    json!({
                        "id": task_id,
                        "alias": peer_alias,
                        "files": files
                            .iter()
                            .map(|(name, size)| json!({ "name": name, "size": size }))
                            .collect::<Vec<_>>(),
                        "text": text,
                    }),
                ),
                LanEvent::TransferChanged(task) => emit("transfer", transfer(&task)),
                LanEvent::Progress(progress) => {
                    let done = progress.bytes_done >= progress.bytes_total;
                    let due = reported
                        .get(&progress.task_id)
                        .is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
                    if done {
                        reported.remove(&progress.task_id);
                    } else if due {
                        reported.insert(progress.task_id.clone(), Instant::now());
                    }
                    if done || due {
                        emit(
                            "progress",
                            json!({
                                "id": progress.task_id,
                                "done": progress.bytes_done,
                                "total": progress.bytes_total,
                            }),
                        );
                    }
                }
                LanEvent::TextReceived(row) => emit("text", message(&row)),
                LanEvent::PairRequest {
                    request_id,
                    peer_alias,
                    peer_fingerprint,
                } => {
                    PAIRING
                        .lock()
                        .expect("pairing lock")
                        .insert(request_id.clone(), peer_fingerprint);
                    emit("pair", json!({ "id": request_id, "alias": peer_alias }));
                }
                LanEvent::SyncRequest {
                    request_id,
                    peer_alias,
                    ..
                } => emit("sync", json!({ "id": request_id, "alias": peer_alias })),
            }
        }
    });
}

/// The usual port, or a free one when something else holds it.
fn listen_port() -> u16 {
    if TcpListener::bind(("0.0.0.0", DEFAULT_PORT)).is_ok() {
        return DEFAULT_PORT;
    }
    TcpListener::bind(("0.0.0.0", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .unwrap_or(DEFAULT_PORT)
}

async fn start(
    data_dir: PathBuf,
    save_dir: PathBuf,
    alias: String,
    tablet: bool,
) -> Result<Value, Failure> {
    let mut running = SERVICE.lock().await;
    if let Some(service) = running.as_ref() {
        return Ok(settings(service, service.config().listen_port));
    }
    for directory in [&data_dir, &save_dir] {
        std::fs::create_dir_all(directory).map_err(LanError::from)?;
    }
    let mut config = LanConfig::new(alias, data_dir, save_dir);
    config.listen_port = listen_port();
    config.device_type = if tablet {
        DeviceType::Tablet
    } else {
        DeviceType::Phone
    };
    // The crate reads its saved switch over this default.
    config.discoverable = OWN_DISCOVERY;
    let port = config.listen_port;
    let service = Arc::new(LanService::new(config)?);
    // The phone accepts files from a paired device without asking unless told otherwise.
    if service.storage().setting("auto_accept")?.is_none() {
        service.set_auto_accept(true)?;
    }
    forward_events(&service);
    service.start().await?;
    *running = Some(service.clone());
    Ok(settings(&service, port))
}

/// `host` or `host:port`, as the manual connect field takes it.
fn split_address(address: &str) -> (&str, u16) {
    let address = address.trim();
    match address.split_once(':') {
        Some((host, port)) if !port.contains(':') => match port.parse::<u16>() {
            Ok(port) if port > 0 => (host, port),
            _ => (address, DEFAULT_PORT),
        },
        _ => (address, DEFAULT_PORT),
    }
}

/// Reaches a device and records it.
async fn add(service: &LanService, host: &str, port: u16) -> Result<DiscoveredDevice, Failure> {
    let address = tokio::net::lookup_host((host, port))
        .await
        .map_err(LanError::from)?
        .find(std::net::SocketAddr::is_ipv4)
        .ok_or_else(|| Failure::new("msg.lanError", "no address"))?;
    let found = service.add_manual_device(address).await?;
    if found.fingerprint == service.fingerprint() {
        return Err(Failure::new("msg.lanSelf", "this device"));
    }
    Ok(found)
}

async fn run(request: &str) -> Result<Value, Failure> {
    let command: Command =
        serde_json::from_str(request).map_err(|error| Failure::new("msg.lanError", error))?;
    if let Command::Start {
        data_dir,
        save_dir,
        alias,
        tablet,
    } = command
    {
        return start(data_dir, save_dir, alias, tablet).await;
    }
    let service = service().await?;
    let port = service.config().listen_port;
    Ok(match command {
        Command::Start { .. } => unreachable!("handled above"),
        Command::Settings => settings(&service, port),
        Command::Devices => devices(&service, &service.devices()),
        Command::Trusted => Value::Array(
            service
                .trusted_devices()
                .iter()
                .map(|row| json!({ "fingerprint": row.fingerprint, "alias": row.alias }))
                .collect(),
        ),
        Command::SetAlias { alias } => {
            service.set_alias(&alias).await?;
            settings(&service, port)
        }
        Command::SetDiscoverable { on } => {
            if OWN_DISCOVERY {
                service.set_discoverable(on).await?;
            } else {
                service
                    .storage()
                    .save_setting(DISCOVERABLE, if on { "1" } else { "0" })?;
            }
            settings(&service, port)
        }
        Command::SetAcceptIncoming { on } => {
            service.set_accept_incoming(on)?;
            settings(&service, port)
        }
        Command::SetAutoAccept { on } => {
            service.set_auto_accept(on)?;
            settings(&service, port)
        }
        Command::AddDevice { address } => {
            let (host, port) = split_address(&address);
            device(&add(&service, host, port).await?)
        }
        Command::ConnectByQr {
            ip,
            port,
            fingerprint,
        } => {
            if fingerprint == service.fingerprint() {
                return Err(Failure::new("msg.lanSelf", "this device"));
            }
            let found = add(&service, &ip, port).await?;
            if found.fingerprint != fingerprint {
                return Err(Failure::new("msg.lanError", "another device answered"));
            }
            service.pair(&fingerprint).await?;
            Value::String(fingerprint)
        }
        Command::Peer { host, port } => device(&add(&service, &host, port).await?),
        Command::Scan => {
            service.scan_subnet().await?;
            Value::Null
        }
        Command::Pair { fingerprint } => {
            service.pair(&fingerprint).await?;
            Value::Null
        }
        Command::RespondPair { id, accept } => {
            let asked = PAIRING.lock().expect("pairing lock").remove(&id);
            service.respond_pair(&id, accept).await?;
            if let Some(fingerprint) = asked.filter(|_| accept) {
                recorded(&service, &fingerprint).await;
            }
            Value::Null
        }
        Command::Unpair { fingerprint } => {
            service.unpair(&fingerprint)?;
            Value::Null
        }
        Command::RespondIncoming { id, accept } => {
            let decision = if accept {
                IncomingDecision::Accept { save_dir: None }
            } else {
                IncomingDecision::Reject
            };
            service.respond_incoming(&id, decision).await?;
            Value::Null
        }
        Command::SendText { fingerprint, text } => {
            message(&service.send_text(&fingerprint, text).await?)
        }
        Command::SendFile { fingerprint, path } => {
            // A gone device or an unreadable file starts no transfer. Past this point the crate
            // records a failed one, which the conversation shows with a resend button.
            if !service
                .devices()
                .iter()
                .any(|found| found.fingerprint == fingerprint)
            {
                return Err(Failure::new("msg.lanError", "the device is gone"));
            }
            tokio::fs::File::open(&path).await.map_err(LanError::from)?;
            let _ = service.send_files(&fingerprint, vec![path]).await;
            Value::Null
        }
        Command::Conversation { fingerprint } => Value::Array(
            service
                .conversation(&fingerprint)
                .iter()
                .map(message)
                .collect(),
        ),
        Command::Remove { id } => {
            service.remove_history(&id)?;
            Value::Null
        }
        Command::SyncPull { fingerprint } => Value::String(service.sync_pull(&fingerprint).await?),
        Command::RespondSync {
            id,
            accept,
            payload,
        } => {
            service.respond_sync(&id, accept, payload).await?;
            Value::Null
        }
        Command::MyQr => match lan_service::discovery::usable_interfaces()
            .ok()
            .and_then(|list| list.into_iter().next())
        {
            Some(interface) => json!({
                "ip": interface.ipv4.to_string(),
                "port": port,
                "fingerprint": service.fingerprint(),
                "alias": service.alias(),
            }),
            None => Value::Null,
        },
    })
}

#[cfg(test)]
mod tests;
