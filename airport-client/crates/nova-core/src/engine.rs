//! The connection: starting and stopping the sing-box core, taking over and giving back the
//! system proxy, recovering from a crashed core. Both desktop shells drive this; each tells it
//! where to keep files and hears about changes through [`Events`].

use crate::connection::{reduce, ConnEvent, Phase};
use crate::message::{msg, text};
#[cfg(windows)]
use crate::network_settings::default_proxy_port;
use crate::network_settings::{self, NetworkSettings};
use crate::startup::check_proxy_egress;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::unix_proxy;
use crate::{hide_console, mode_switch, port_reclaim, probe, proxy_conflict, recovery, startup, storage, traffic, tun, tun_service};
#[cfg(windows)]
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::net::SocketAddr;
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread;
use std::time::{Duration, Instant};

/// What a shell is told while the connection changes.
pub trait Events: Send + Sync {
    fn state(&self, snapshot: Snapshot);
    /// A stage of a start was reached, for the progress line shown while connecting.
    fn progress(&self, stage: &str, elapsed_ms: u64);
}

pub struct Core {
    pub phase: Phase,
    pub message: String,
    pub child: Option<CoreProcess>,
    pub tun_credentials: Option<PathBuf>,
    pub config_path: Option<PathBuf>,
    pub logs: Arc<Mutex<Vec<String>>>,
    pub auto_reconnect: bool,
    pub recovery: recovery::Recovery,
    pub recovery_intent_path: Option<PathBuf>,
    pub mode: String,
    pub network: NetworkSettings,
    pub traffic_endpoint: Option<traffic::Endpoint>,
    pub proxy_backup: Option<ProxyBackup>,
    pub proxy_backup_path: Option<PathBuf>,
    /// Requested protection and the last confirmed firewall installation are separate.
    pub tun_guard: bool,
    pub guard_confirmed: bool,
    pub switch_guard: bool,
    pub service_core: bool,
    pub guard_checked: Option<Instant>,
    /// Cancels the connect in flight. Shared with `ConnectInterrupt` (managed state) so a
    /// disconnect can set it WITHOUT the Core lock — the whole point: the connect holds that
    /// lock through waits of up to ~30 s, and this flag is how those waits are cut short.
    pub interrupt: Arc<AtomicBool>,
}

#[cfg(windows)]
#[derive(Serialize, Deserialize)]
pub struct ProxyBackup {
    #[serde(default = "default_proxy_port")]
    owned_port: u16,
    enabled: u32,
    server: Option<String>,
    override_hosts: Option<String>,
    #[serde(default)]
    auto_config_url: Option<String>,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub type ProxyBackup = unix_proxy::Backup;

#[derive(Serialize, Clone)]
pub struct Snapshot {
    pub mode: String,
    pub phase: Phase,
    pub message: String,
    pub logs: Vec<String>,
    /// The tunnel dropped and the kill switch is holding the network closed.
    pub blocked: bool,
    /// The kill switch is armed: were the tunnel to drop, the network would be held closed.
    /// Lets the UI confirm protection is really in effect, not only that the setting is on.
    pub guarded: bool,
}

pub fn remember(logs: &Mutex<Vec<String>>, line: &str) {
    log::info!("{line}");
    // A poisoned buffer must not cascade into panics from every later log call
    // (relay threads, watch_child under the Core lock): log lines are append-only
    // strings, safe to keep using after a writer panicked.
    let mut logs = logs.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    logs.push(format!(
        "{}  {}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        line
    ));
    if logs.len() > 200 {
        let extra = logs.len() - 200;
        logs.drain(0..extra);
    }
}

pub fn relay(reader: impl Read + Send + 'static, logs: Arc<Mutex<Vec<String>>>) {
    thread::spawn(move || {
        let mut limiter = airport_tun_service::log_rate::CoreLogLimiter::new(Instant::now());
        for line in BufReader::new(reader).lines() {
            let Ok(line) = line else { break };
            if !line.is_empty() {
                let (accept, summary) = limiter.accept(Instant::now(), &line);
                if let Some(summary) = summary {
                    remember(&logs, &summary);
                }
                if accept {
                    remember(&logs, &line);
                }
            }
        }
        if let Some(summary) = limiter.finish() {
            remember(&logs, &summary);
        }
    });
}

impl Core {
    pub fn new() -> Self {
        Self {
            phase: Phase::Idle,
            message: "native.noSubscriptionImported".into(),
            child: None,
            tun_credentials: None,
            config_path: None,
            logs: Arc::new(Mutex::new(Vec::new())),
            auto_reconnect: true,
            recovery: recovery::Recovery::default(),
            recovery_intent_path: None,
            mode: "system".into(),
            network: NetworkSettings::default(),
            traffic_endpoint: None,
            proxy_backup: None,
            proxy_backup_path: None,
            tun_guard: false,
            guard_confirmed: false,
            switch_guard: false,
            service_core: false,
            guard_checked: None,
            interrupt: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn push_log(&mut self, line: impl Into<String>) {
        remember(&self.logs, &line.into());
    }

    pub fn record_recovery_intent(&mut self, connected: bool) {
        if let Some(path) = &self.recovery_intent_path {
            if let Err(error) =
                storage::write_private(path, if connected { b"true" } else { b"false" })
            {
                self.push_log(msg("recovery.intentWriteFailed", &[("error", text(error))]));
            }
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            mode: self.mode.clone(),
            phase: self.phase,
            message: self.message.clone(),
            logs: self
                .logs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone(),
            blocked: self.guard_confirmed && (self.switch_guard || self.child.is_none()),
            guarded: self.guard_confirmed && self.tun_guard,
        }
    }

    pub fn apply(&mut self, event: ConnEvent) -> Result<(), String> {
        self.phase = reduce(self.phase, event)?;
        Ok(())
    }
}

#[cfg(windows)]
pub fn notify_windows_proxy_changed() {
    use std::ffi::c_void;
    #[link(name = "wininet")]
    extern "system" {
        fn InternetSetOptionW(
            handle: *mut c_void,
            option: u32,
            buffer: *mut c_void,
            length: u32,
        ) -> i32;
    }
    unsafe {
        // INTERNET_OPTION_SETTINGS_CHANGED / INTERNET_OPTION_REFRESH.
        InternetSetOptionW(std::ptr::null_mut(), 39, std::ptr::null_mut(), 0);
        InternetSetOptionW(std::ptr::null_mut(), 37, std::ptr::null_mut(), 0);
    }
}

#[cfg(windows)]
pub fn enable_system_proxy(backup_path: &Path, port: u16) -> Result<ProxyBackup, String> {
    use winreg::{
        enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE},
        RegKey,
    };
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
            KEY_READ | KEY_WRITE,
        )
        .map_err(|e| e.to_string())?;
    let backup = ProxyBackup {
        owned_port: port,
        enabled: key.get_value("ProxyEnable").unwrap_or(0),
        server: key.get_value("ProxyServer").ok(),
        override_hosts: key.get_value("ProxyOverride").ok(),
        auto_config_url: key.get_value("AutoConfigURL").ok(),
    };
    // An existing rollback file is authoritative (see restore_active_proxy): re-enabling
    // while our own proxy is applied must not snapshot our settings as the original.
    if !backup_path.exists() {
        fs::write(
            backup_path,
            serde_json::to_vec(&backup).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
    }
    let target = format!("127.0.0.1:{port}");
    let mut last_error = String::new();
    for _ in 0..2 {
        let result = (|| -> Result<(), String> {
            key.set_value("ProxyServer", &target)
                .map_err(|error| error.to_string())?;
            key.set_value("ProxyOverride", &"<local>;localhost;127.0.0.1")
                .map_err(|error| error.to_string())?;
            if backup.auto_config_url.is_some() {
                match key.delete_value("AutoConfigURL") {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
            key.set_value("ProxyEnable", &1u32)
                .map_err(|error| error.to_string())?;
            notify_windows_proxy_changed();
            let enabled: u32 = key
                .get_value("ProxyEnable")
                .map_err(|error| error.to_string())?;
            let server: String = key
                .get_value("ProxyServer")
                .map_err(|error| error.to_string())?;
            if enabled != 1 || server != target {
                return Err("native.systemProxyMismatch".into());
            }
            Ok(())
        })();
        match result {
            Ok(()) => return Ok(backup),
            Err(error) => last_error = error,
        }
    }
    Err(msg(
        "native.systemProxyApplyFailed",
        &[("error", text(last_error))],
    ))
}

#[cfg(windows)]
pub fn restore_system_proxy(backup: ProxyBackup) -> Result<(), String> {
    use winreg::{
        enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE},
        RegKey,
    };
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
            KEY_READ | KEY_WRITE,
        )
        .map_err(|e| e.to_string())?;
    let current: String = key.get_value("ProxyServer").unwrap_or_default();
    if current != format!("127.0.0.1:{}", backup.owned_port)
        && current != backup.server.as_deref().unwrap_or_default()
    {
        return Ok(());
    }
    key.set_value("ProxyEnable", &backup.enabled)
        .map_err(|e| e.to_string())?;
    if let Some(value) = backup.server {
        key.set_value("ProxyServer", &value)
            .map_err(|e| e.to_string())?;
    } else {
        let _ = key.delete_value("ProxyServer");
    }
    if let Some(value) = backup.override_hosts {
        key.set_value("ProxyOverride", &value)
            .map_err(|e| e.to_string())?;
    } else {
        let _ = key.delete_value("ProxyOverride");
    }
    if let Some(value) = backup.auto_config_url {
        key.set_value("AutoConfigURL", &value)
            .map_err(|error| error.to_string())?;
    }
    notify_windows_proxy_changed();
    Ok(())
}

pub fn restore_saved_proxy(core: &mut Core) -> Result<(), String> {
    let Some(path) = core.proxy_backup_path.as_ref() else {
        return Ok(());
    };
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(msg(
                "native.proxyBackupReadFailed",
                &[("error", text(error))],
            ))
        }
    };
    let mut last_error = String::new();
    for _ in 0..2 {
        let backup: ProxyBackup =
            serde_json::from_slice(&raw).map_err(|_| "native.proxyBackupInvalid")?;
        match restore_system_proxy(backup) {
            Ok(()) => {
                fs::remove_file(path).map_err(|error| error.to_string())?;
                core.push_log("log.systemProxyRestored");
                return Ok(());
            }
            Err(error) => last_error = error,
        }
    }
    Err(msg(
        "native.systemProxyRestoreFailed",
        &[("error", text(last_error))],
    ))
}

pub fn restore_active_proxy(core: &mut Core) -> Result<(), String> {
    // The private recovery file is authoritative and remains available after a
    // partial failure. Never overwrite it with a new proxy snapshot.
    core.proxy_backup = None;
    restore_saved_proxy(core)
}

#[cfg(not(windows))]
pub fn restore_system_proxy(backup: ProxyBackup) -> Result<(), String> {
    unix_proxy::restore(backup)
}

pub fn emit_state(events: &dyn Events, core: &Core) {
    events.state(core.snapshot());
}

#[cfg(not(windows))]
pub fn diagnose_system_proxy() -> Result<String, String> {
    unix_proxy::diagnose()
}

#[cfg(windows)]
pub fn diagnose_system_proxy() -> Result<String, String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .map_err(|error| error.to_string())?;
    let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
    Ok(if enabled == 0 {
        "native.systemProxyDisabled"
    } else {
        "native.systemProxyEnabled"
    }
    .into())
}

pub fn resolve_sidecar(name: &str) -> Result<PathBuf, String> {
    crate::sidecar::resolve(name, &[])
}

/// The sing-box core, built from `core/` for the target instead of fetched as a release binary.
pub fn resolve_binary() -> Result<PathBuf, String> {
    resolve_sidecar("airport-core")
}

pub fn startup_progress(core: &mut Core, events: Option<&dyn Events>, stage: &str, started: Instant) {
    let elapsed = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
    core.push_log(msg(
        "log.startupProgress",
        &[("stage", text(stage)), ("milliseconds", elapsed.into())],
    ));
    if let Some(events) = events.filter(|_| core.phase != Phase::Connected) {
        events.progress(stage, elapsed);
    }
}

pub fn spawn_core(core: &mut Core, events: Option<&dyn Events>) -> Result<(), String> {
    let started = Instant::now();
    startup_progress(core, events, "startup.preparing", started);
    let _service_guard = tun_service::connection_guard()?;
    let path = core
        .config_path
        .clone()
        .ok_or("native.importSubscriptionFirst")?;
    let port = core.network.proxy_port;
    // Conflict detection spawns scutil or registry child processes, so it runs on a thread and
    // overlaps the read-only disk reads and config parsing below. The side effects - reclaiming
    // ports, writing to disk - still happen after the conflict verdict, so the behaviour matches
    // the serial version.
    let conflict = thread::spawn(move || proxy_conflict::detail(port));
    let config = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let mut config: serde_json::Value =
        serde_json::from_str(&core.network.apply_to_config(&config)?).map_err(|e| e.to_string())?;
    if let Some(detail) = conflict.join().unwrap_or(None) {
        core.apply(ConnEvent::Fail)?;
        core.message = msg("native.otherProxyInUse", &[("detail", text(detail))]);
        core.push_log(core.message.clone());
        return Err(core.message.clone());
    }
    // Read-only. Overlaps config and process start; applied only after the local core is ready.
    #[cfg(not(windows))]
    let prepared = if core.mode == "system" {
        Some(thread::spawn(move || unix_proxy::prepare_enable(port)))
    } else {
        None
    };
    let listen = core.network.listen_address().to_owned();
    let reclaiming = thread::spawn(move || port_reclaim::reclaim(port, &listen));
    tun::configure(&mut config, core.mode == "tun", &core.network.tun)?;
    config["log"] = serde_json::json!({"level":"info", "timestamp":false});
    let endpoint = traffic::Endpoint::new()?;
    endpoint.configure(&mut config);
    if core.mode != "tun" {
        // TUN injects its own cache after validation inside the privileged service.
        let directory = path.parent().ok_or("native.cachePathInvalid")?;
        airport_tun_service::rule_cache::configure(&mut config, directory);
    }
    storage::write_private(&path, config.to_string().as_bytes())?;
    core.traffic_endpoint = Some(endpoint);
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let reclaimed = reclaiming.join().unwrap_or_default();
    if !reclaimed.is_empty() {
        core.push_log(msg("log.proxyPortReclaimed", &[("port", port.into())]));
    }
    if let Err(error) = core.network.ensure_available() {
        core.apply(ConnEvent::Fail)?;
        core.message = error;
        return Err(core.message.clone());
    }
    let binary = match resolve_binary() {
        Ok(binary) => binary,
        Err(message) => {
            core.apply(ConnEvent::Fail)?;
            core.message = message;
            core.push_log(core.message.clone());
            return Err(core.message.clone());
        }
    };
    // Spawn the core straight away: `sing-box run` parses and validates the config itself, so a
    // separate `sing-box check` beforehand only doubled the process spawn (cold and
    // Gatekeeper-gated on macOS) on every connect. A bad config now surfaces as a start failure
    // (local proxy) or is caught by the TUN service's own `safe_config`, instead of blocking the
    // connect on an extra launch each time.
    startup_progress(core, events, "startup.starting", started);
    let process = if core.mode == "tun" || core.service_core {
        tun_service::ServiceProcess::start(
            core.tun_credentials
                .as_deref()
                .ok_or("native.tunServiceNotInitialized")?,
            config,
            core.mode == "tun" && core.network.tun.kill_switch,
            core.logs.clone(),
            &core.interrupt,
        )
        .map(CoreProcess::Service)
    } else {
        {
            let mut cmd = Command::new(&binary);
            hide_console(&mut cmd)
                .arg("run")
                .arg("-c")
                .arg(&path)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map(|mut child| {
                    if let Some(out) = child.stdout.take() {
                        relay(out, core.logs.clone());
                    }
                    if let Some(err) = child.stderr.take() {
                        relay(err, core.logs.clone());
                    }
                    CoreProcess::Local(child)
                })
                .map_err(|e| e.to_string())
        }
    };
    match process {
        Ok(child) => {
            core.child = Some(child);
            core.apply(ConnEvent::CoreSpawned)?;
            core.message = "status.connecting".into();
            if let Some(events) = events {
                emit_state(events, core);
            }
            if let Err(error) = startup::wait_for_listener(addr, startup::LISTENER_TIMEOUT, || {
                // A disconnect racing this connect aborts the wait within one poll interval.
                if core.interrupt.load(Ordering::SeqCst) {
                    return Err("native.connectCancelled".into());
                }
                core.child.as_mut().unwrap().try_wait()
            }) {
                if let Some(mut child) = core.child.take() {
                    if let Err(stop_error) = terminate_child(&mut child) {
                        core.push_log(stop_error);
                        core.child = Some(child);
                    }
                }
                core.apply(ConnEvent::Fail)?;
                core.message = error;
                core.push_log(core.message.clone());
                return Err(core.message.clone());
            }
            let interrupt = core.interrupt.clone();
            if let Some(CoreProcess::Service(service)) = core.child.as_mut() {
                if let Err(error) = service.wait_ready(&interrupt) {
                    let _ = core.apply(ConnEvent::Fail);
                    return Err(error);
                }
            }
            startup_progress(core, events, "startup.verifying", started);
            // A failed probe of an external site does not mean the local proxy failed to start:
            // it is recorded as a diagnostic and the takeover continues. verify_proxy_egress still
            // catches the core exiting, a service error and the local port being closed.
            match verify_proxy_egress(core, port) {
                Ok(Some(error)) => core.push_log(msg(
                    "log.proxyEgressUnconfirmed", &[("error", text(error))],
                )),
                Ok(None) => {}
                Err(error) => {
                    if let Some(mut child) = core.child.take() {
                        if let Err(stop_error) = terminate_child(&mut child) {
                            core.push_log(stop_error);
                            core.child = Some(child);
                        }
                    }
                    core.apply(ConnEvent::Fail)?;
                    core.message = error;
                    core.push_log(core.message.clone());
                    return Err(core.message.clone());
                }
            }
            startup_progress(core, events, "startup.applying", started);
            if core.mode == "system" {
                let backup_path = core
                    .proxy_backup_path
                    .clone()
                    .ok_or("native.proxyBackupPathUnknown")?;
                #[cfg(not(windows))]
                let enabled = match prepared.unwrap().join() {
                    Ok(Ok((backup, changes))) => {
                        unix_proxy::commit_enable(&backup_path, backup, changes)
                    }
                    Ok(Err(error)) => Err(error),
                    Err(_) => Err(msg(
                        "native.systemProxyApplyFailed",
                        &[("error", text("prepare"))],
                    )),
                };
                #[cfg(windows)]
                let enabled = enable_system_proxy(&backup_path, port);
                match enabled {
                    Ok(backup) => core.proxy_backup = Some(backup),
                    Err(err) => {
                        if let Err(recovery_error) = restore_saved_proxy(core) {
                            core.push_log(recovery_error);
                        }
                        // A failed stop keeps the handle: a prior failed stop cannot be
                        // treated as a free port (see stop_child below).
                        if let Some(mut child) = core.child.take() {
                            if let Err(stop_error) = terminate_child(&mut child) {
                                core.push_log(stop_error);
                                core.child = Some(child);
                            }
                        }
                        core.apply(ConnEvent::Fail)?;
                        core.message =
                            msg("native.systemProxyEnableFailed", &[("error", text(err))]);
                        return Err(core.message.clone());
                    }
                }
            }
            // 启动/恢复只能确认保护，不能根据旧配置或默认值清除服务保留的保护。
            if !core.switch_guard && core.mode == "tun" {
                let wanted = core.network.tun.kill_switch || matches!(
                    core.child.as_ref(), Some(CoreProcess::Service(service)) if service.protection_requested()
                );
                let armed = match core.child.as_ref() {
                    Some(CoreProcess::Service(service)) if wanted => service.arm(),
                    Some(CoreProcess::Service(_)) => Ok(()),
                    _ => Err("native.tunCoreStopped".into()),
                };
                match armed {
                    Ok(()) => {
                        core.tun_guard = wanted;
                        core.guard_confirmed = wanted;
                    }
                    // 未确认保护就不能报告连接成功；原有系统规则保持不动。
                    Err(error) => {
                        core.guard_confirmed = false;
                        // A failed stop keeps the handle: a prior failed stop cannot be
                        // treated as a free port (see stop_child below).
                        if let Some(mut child) = core.child.take() {
                            if let Err(stop_error) = terminate_child(&mut child) {
                                core.push_log(stop_error);
                                core.child = Some(child);
                            }
                        }
                        core.apply(ConnEvent::Fail)?;
                        core.message = error;
                        core.push_log(core.message.clone());
                        return Err(core.message.clone());
                    }
                }
            }
            core.apply(ConnEvent::CoreReady)?;
            startup_progress(core, events, "status.connected", started);
            core.message = msg(
                "native.proxyStarted",
                &[
                    ("address", text(core.network.listen_address())),
                    ("port", port.into()),
                ],
            );
            core.push_log(msg("log.coreStarted", &[("path", text(binary.display()))]));
            Ok(())
        }
        Err(err) => {
            core.apply(ConnEvent::Fail)?;
            // A service copy that is too old is not a missing sing-box, so show the repair hint
            // the user can act on instead.
            core.message = if err == "native.tunServiceOutdated" {
                err
            } else {
                msg("native.coreSpawnFailed", &[("error", text(err))])
            };
            core.push_log(core.message.clone());
            Err(core.message.clone())
        }
    }
}

/// Diagnoses reachability of an external site and keeps checking the core's real state. A
/// warning does not hold up the start.
pub fn verify_proxy_egress(core: &mut Core, port: u16) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(check_proxy_egress(port));
    });
    startup::wait_for_egress(
        rx,
        SocketAddr::from(([127, 0, 0, 1], port)),
        startup::EGRESS_TIMEOUT + Duration::from_secs(1),
        || {
            // A disconnect racing this connect aborts the wait within one poll interval.
            if core.interrupt.load(Ordering::SeqCst) {
                return Err("native.connectCancelled".into());
            }
            match core.child.as_mut() {
                Some(child) => child.try_wait(),
                None => Ok(Some("process missing".into())),
            }
        },
    )
}

pub fn start_core(core: &mut Core, events: Option<&dyn Events>) -> Result<(), String> {
    if core.config_path.is_none() {
        return Err("native.signInAndImportFirst".into());
    }
    if matches!(core.phase, Phase::Idle | Phase::Failed) {
        core.apply(ConnEvent::Start)?;
    } else {
        return Err("native.cannotConnectNow".into());
    }
    // A prior failed stop cannot be treated as a free port.
    stop_child(core)?;
    restore_saved_proxy(core)?;
    core.auto_reconnect = true;
    core.recovery.reset();
    // 断线后改用系统代理也要先建立新连接，再提交切换；不能在启动前解除旧保护。
    if core.mode != "tun" && !core.switch_guard {
        if let Some(path) = core.tun_credentials.as_deref().filter(|path| path.exists()) {
            let status = tun_service::guard_status(path)?;
            if status.protection_requested || status.blocking {
                tun_service::protect_switch(path)?;
                core.switch_guard = true;
                core.guard_confirmed = true;
                core.service_core = true;
            }
        }
    }
    core.message = "status.preparing".into();
    if let Some(events) = events {
        emit_state(events, core);
    }
    spawn_core(core, events)?;
    mode_switch::finish(core)?;
    core.recovery.healthy(Instant::now());
    core.record_recovery_intent(true);
    Ok(())
}

pub enum CoreProcess {
    Local(Child),
    Service(tun_service::ServiceProcess),
}

impl CoreProcess {
    pub fn try_wait(&mut self) -> Result<Option<String>, String> {
        match self {
            Self::Local(child) => child
                .try_wait()
                .map(|status| status.map(|s| s.to_string()))
                .map_err(|e| e.to_string()),
            Self::Service(service) => service.poll(),
        }
    }
}

pub fn stop_child(core: &mut Core) -> Result<(), String> {
    if let Some(mut child) = core.child.take() {
        if let Err(error) = terminate_child(&mut child) {
            core.child = Some(child);
            return Err(error);
        }
    }
    Ok(())
}

pub fn terminate_child(child: &mut CoreProcess) -> Result<(), String> {
    match child {
        CoreProcess::Local(local) => terminate_local_child(local),
        CoreProcess::Service(service) => service
            .stop()
            .map_err(|error| msg("native.tunStopUnconfirmed", &[("error", text(error))])),
    }
}

// Give sing-box time to remove native DNS and routes before forcing termination.
pub fn terminate_local_child(child: &mut Child) -> Result<(), String> {
    if child.try_wait().ok().flatten().is_some() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &child.id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if child.try_wait().ok().flatten().is_some() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(40));
        }
    }
    if let Err(error) = child.kill() {
        if child.try_wait().map_err(|e| e.to_string())?.is_none() {
            return Err(error.to_string());
        }
    }
    child.wait().map(|_| ()).map_err(|e| e.to_string())
}

/// Lifts the kill switch. Disconnecting is the user's decision to be without the tunnel, so
/// it must also end whatever the tunnel's absence was blocking.
pub fn release_tun_guard(core: &mut Core) -> Result<(), String> {
    // 即使当前进程尚未读到保护状态，明确断开也能解除上次运行留下的保护。
    if let Some(path) = core.tun_credentials.as_deref().filter(|path| path.exists()) {
        if let Err(error) = tun_service::release_guard(path) {
            core.guard_confirmed = false;
            core.push_log(msg("log.tunGuardReleaseFailed", &[("error", text(&error))]));
            return Err(error);
        }
    } else if core.tun_guard || core.switch_guard {
        return Err("native.tunServiceNotInitialized".into());
    }
    core.guard_checked = None;
    core.tun_guard = false;
    core.guard_confirmed = false;
    core.switch_guard = false;
    Ok(())
}

/// Words a failure for a user whose network is being held closed by the kill switch.
pub fn guard_notice(core: &mut Core) {
    if core.guard_confirmed && (core.switch_guard || core.child.is_none()) {
        core.message = msg("native.tunGuardBlocking", &[("error", text(&core.message))]);
    }
}

pub fn stop_core(core: &mut Core) -> Result<(), String> {
    stop_core_with_guard(core, true)
}

/// 内部故障清理不是用户解除保护，规则回滚失败等路径不能借此放行。
pub fn stop_core_preserving_guard(core: &mut Core) -> Result<(), String> {
    stop_core_with_guard(core, false)
}

pub fn stop_core_with_guard(core: &mut Core, release: bool) -> Result<(), String> {
    core.record_recovery_intent(false);
    core.recovery.reset();
    core.traffic_endpoint = None;
    core.auto_reconnect = false;
    // 主动断开才解除；失败保留保护并报告，不能依赖心跳超时自动放行。
    let guard_release = if release {
        release_tun_guard(core)
    } else {
        Ok(())
    };
    core.service_core = false;
    let recovery = restore_active_proxy(core);
    if core.phase == Phase::Idle && core.child.is_none() {
        return guard_release.and(recovery);
    }
    let _ = core.apply(ConnEvent::Stop);
    let stopped = stop_child(core);
    if let Err(error) = recovery.and(stopped) {
        let _ = core.apply(ConnEvent::Fail);
        core.message = error.clone();
        core.push_log(error.clone());
        return Err(error);
    }
    if core.phase == Phase::Disconnecting {
        core.apply(ConnEvent::Stopped)?;
    }
    if let Err(error) = guard_release {
        core.message = error.clone();
        core.push_log(error.clone());
        return Err(error);
    }
    // The stop is complete: no connect is left in flight for the flag to cancel.
    core.interrupt.store(false, Ordering::SeqCst);
    core.message = "status.disconnected".into();
    core.push_log("log.disconnectedManually");
    Ok(())
}

pub fn queue_core_recovery(core: &mut Core, reason: String) {
    core.traffic_endpoint = None;
    if let Some((attempt, delay)) = core.recovery.schedule(Instant::now()) {
        if core.phase != Phase::Reconnecting {
            let _ = core.apply(ConnEvent::Fail);
            let _ = core.apply(ConnEvent::Retry);
        }
        core.message = msg(
            "recovery.coreScheduled",
            &[
                ("attempt", attempt.into()),
                ("seconds", delay.into()),
                ("error", text(reason)),
            ],
        );
    } else {
        let _ = core.apply(ConnEvent::Fail);
        core.auto_reconnect = false;
        core.record_recovery_intent(false);
        core.message = msg("recovery.coreExhausted", &[("error", text(reason))]);
        guard_notice(core);
    }
    core.push_log(core.message.clone());
}

pub fn failed_recovery_cleanup(core: &mut Core) -> Result<(), String> {
    core.traffic_endpoint = None;
    let stopped = stop_child(core);
    let restored = restore_active_proxy(core);
    stopped.and(restored)
}

pub fn stop_unsafe_recovery(core: &mut Core, error: String) {
    core.auto_reconnect = false;
    core.recovery.reset();
    core.record_recovery_intent(false);
    if core.phase == Phase::Connected {
        let _ = core.apply(ConnEvent::CoreExited);
    }
    let _ = core.apply(ConnEvent::Fail);
    core.message = msg("recovery.cleanupBlocked", &[("error", text(error))]);
    core.push_log(core.message.clone());
    guard_notice(core);
}

pub fn handle_core_exit(core: &mut Core, status: String, uncertain: bool) {
    // A failed status read is not evidence that the old process exited. Stop and reap
    // it first; if that cannot be confirmed, never start a second core on its port.
    if uncertain {
        if let Err(error) = failed_recovery_cleanup(core) {
            stop_unsafe_recovery(core, error);
            return;
        }
    } else {
        core.child = None;
        core.traffic_endpoint = None;
    }
    if matches!(core.phase, Phase::Idle | Phase::Disconnecting) {
        return;
    }
    core.push_log(msg("log.coreExited", &[("status", text(&status))]));
    if let Err(error) = restore_active_proxy(core) {
        stop_unsafe_recovery(core, error);
        return;
    }
    let was_connected = core.phase == Phase::Connected;
    if was_connected {
        let _ = core.apply(ConnEvent::CoreExited);
    }
    if core.auto_reconnect && was_connected {
        core.message = "native.coreExitedReconnecting".into();
        queue_core_recovery(core, status);
    } else {
        let reconnecting = !was_connected && core.phase == Phase::Reconnecting;
        let _ = core.apply(ConnEvent::Fail);
        core.auto_reconnect = false;
        core.record_recovery_intent(false);
        core.message = msg(
            if reconnecting {
                "native.reconnectFailed"
            } else {
                "native.coreCrashed"
            },
            &[("status", text(status))],
        );
        guard_notice(core);
    }
}

pub fn watch_child(events: Arc<dyn Events>, state: Arc<Mutex<Core>>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let mut core = match state.lock() {
            Ok(guard) => guard,
            // A poisoned lock means another thread panicked while holding Core. Recover the guard
            // instead of `continue`-ing forever: otherwise this watcher would spin silently for the
            // rest of the process's life, permanently disabling exit detection and auto-reconnect.
            Err(poisoned) => poisoned.into_inner(),
        };
        let observation = core
            .child
            .as_mut()
            .and_then(|child| match child.try_wait() {
                Ok(Some(status)) => Some((status.to_string(), false)),
                Ok(None) => None,
                Err(error) => Some((error.to_string(), true)),
            });
        if let Some((status, uncertain)) = observation {
            handle_core_exit(&mut core, status, uncertain);
            emit_state(events.as_ref(), &core);
        }
        if core.child.is_some() && core.phase == Phase::Connected {
            core.recovery.healthy(Instant::now());
        }
        if core
            .guard_checked
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(2))
        {
            core.guard_checked = Some(Instant::now());
            if let Some(path) = core.tun_credentials.clone().filter(|path| path.exists()) {
                let previous = (core.tun_guard, core.guard_confirmed);
                match tun_service::guard_status(&path) {
                    Ok(response) => {
                        core.tun_guard = response.protection_requested;
                        core.guard_confirmed = response.blocking && response.error.is_none();
                        if let Some(error) = response.protection_error {
                            if previous.1 || !previous.0 {
                                core.push_log(msg(
                                    "log.tunGuardArmFailed",
                                    &[("error", text(error))],
                                ));
                            }
                        }
                    }
                    Err(_) => core.guard_confirmed = false,
                }
                if previous != (core.tun_guard, core.guard_confirmed) {
                    emit_state(events.as_ref(), &core);
                }
            }
        }
        if core.child.is_none()
            && core.auto_reconnect
            // A pending cancellation (the user clicked disconnect) must not be raced by one
            // more retry; the disconnect waiting on this lock ends the loop for good.
            && !core.interrupt.load(Ordering::SeqCst)
            && core.phase == Phase::Reconnecting
            && core.recovery.due(Instant::now())
        {
            match spawn_core(&mut core, Some(events.as_ref())).and_then(|_| mode_switch::finish(&mut core)) {
                Ok(()) => {
                    core.recovery.healthy(Instant::now());
                    core.record_recovery_intent(true);
                }
                Err(error) if core.phase == Phase::Connected && core.switch_guard => {
                    core.message = error;
                    guard_notice(&mut core);
                }
                Err(error) => match failed_recovery_cleanup(&mut core) {
                    Ok(()) => queue_core_recovery(&mut core, error),
                    Err(cleanup) => stop_unsafe_recovery(&mut core, cleanup),
                },
            }
            emit_state(events.as_ref(), &core);
        }
    });
}

/// Where the connection keeps its files, and what an earlier run may have left behind: a
/// system proxy still pointing here is given back, saved network settings are loaded.
pub fn initialize(core: &mut Core, dir: &std::path::Path) {
    core.recovery_intent_path = Some(dir.join("connection-intent.json"));
    core.proxy_backup_path = Some(dir.join("proxy-backup.json"));
    core.tun_credentials = Some(dir.join("tun-service.json"));
    // Only local state is restored here; protection is confirmed by the read-only status poll and
    // never released on start.
    if let Err(error) = restore_saved_proxy(core) {
        core.push_log(error);
    }
    match network_settings::load(&dir.join("network-settings.json")) {
        Ok(settings) => core.network = settings,
        Err(error) => core.push_log(error),
    }
}

fn check_mode(mode: &str) -> Result<(), String> {
    if !matches!(mode, "system" | "tun" | "manual") {
        return Err("native.connectionModeInvalid".into());
    }
    Ok(())
}

fn write_config(core: &mut Core, dir: &std::path::Path, config: &str) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|err| err.to_string())?;
    let path = dir.join("config.json");
    let config = core.network.apply_to_config(config)?;
    storage::write_private(&path, config.as_bytes())?;
    core.config_path = Some(path);
    Ok(())
}

/// Saves the profile the next connect runs.
pub fn save_profile(core: &mut Core, dir: &std::path::Path, config: &str) -> Result<(), String> {
    if !matches!(core.phase, Phase::Idle | Phase::Failed) {
        return Err("native.disconnectToSaveProfile".into());
    }
    write_config(core, dir, config)?;
    core.message = "native.subscriptionSaved".into();
    core.push_log("log.profileSaved");
    Ok(())
}

/// Mirrors the live selection to the saved profile WHILE CONNECTED, so a core restart (crash
/// recovery, watchdog respawn) keeps the node the user hot-switched to. The running core never
/// re-reads the file, so the write cannot disturb the active tunnel.
pub fn mirror_profile(core: &mut Core, dir: &std::path::Path, config: &str) -> Result<(), String> {
    write_config(core, dir, config)?;
    core.push_log("log.profileSaved");
    Ok(())
}

/// Disconnects and forgets the saved profile.
pub fn clear_profile(core: &mut Core) -> Result<(), String> {
    stop_core(core)?;
    if let Some(path) = core.config_path.as_ref() {
        if path.exists() {
            fs::remove_file(path).map_err(|err| err.to_string())?;
        }
    }
    core.config_path = None;
    core.message = "native.signedOutProfileCleared".into();
    core.push_log("log.signedOut");
    Ok(())
}

pub fn connect(core: &mut Core, events: &dyn Events, mode: String) -> Result<Snapshot, String> {
    check_mode(&mode)?;
    if !matches!(core.phase, Phase::Idle | Phase::Failed) {
        return Err("native.cannotConnectNow".into());
    }
    // Only an explicit user connect clears a pending cancellation; auto-reconnect retries
    // never do, so one disconnect stops the whole retry loop.
    core.interrupt.store(false, Ordering::SeqCst);
    let previous_mode = core.mode.clone();
    core.mode = mode;
    if let Err(error) = start_core(core, Some(events)) {
        if core.phase == Phase::Connected && core.switch_guard {
            // The new path is verified and only the reply that lifted the protection is
            // uncertain, so a cleanup must not tear that path down again.
            core.message = error;
            guard_notice(core);
            emit_state(events, core);
            return Err(core.message.clone());
        }
        // The attempt never connected: later reconnect paths that trust `core.mode`
        // (crash recovery, tray toggles) must not respawn in a mode that never worked.
        // Reverted only after the cleanup, which must see the mode the attempt used.
        let cleanup = failed_recovery_cleanup(core);
        core.mode = previous_mode;
        if let Err(cleanup) = cleanup {
            stop_unsafe_recovery(core, cleanup);
            return Err(core.message.clone());
        }
        let _ = core.apply(ConnEvent::Fail);
        core.record_recovery_intent(false);
        core.message = error.clone();
        guard_notice(core);
        return Err(core.message.clone());
    }
    Ok(core.snapshot())
}

/// Stops the connection and lifts the kill switch. The caller sets the interrupt flag before
/// taking the lock, so a connect in flight lets go of it.
pub fn disconnect(core: &mut Core) -> Result<Snapshot, String> {
    stop_core(core)?;
    Ok(core.snapshot())
}

/// Changes the takeover mode, or with `config` while connected, reloads that profile online.
pub fn set_connection_mode(
    core: &mut Core,
    events: &dyn Events,
    mode: String,
    config: Option<String>,
) -> Result<(), String> {
    check_mode(&mode)?;
    if core.mode == mode && !(core.phase == Phase::Connected && config.is_some()) {
        return Ok(());
    }
    // Same mode, already connected, and a new config: that is a live reload, covering
    // rule/global, the proxy chain and the rule-set switches. It shares the transactional
    // handover with a mode switch and never falls back to a direct connection along the way;
    // a failed pre-check leaves the old connection and the old config in place.
    if core.phase == Phase::Connected
        && matches!(core.mode.as_str(), "system" | "tun")
        && matches!(mode.as_str(), "system" | "tun")
    {
        let result = mode_switch::switch(core, Some(events), &mode, config.as_deref());
        emit_state(events, core);
        return result;
    }
    if core.mode == mode {
        return Ok(());
    }
    if !matches!(core.phase, Phase::Idle | Phase::Failed) {
        return Err("native.disconnectToChangeMode".into());
    }
    core.mode = mode;
    Ok(())
}

/// Saves network settings; only while disconnected.
pub fn save_network_settings(
    core: &mut Core,
    dir: &std::path::Path,
    mut settings: NetworkSettings,
) -> Result<NetworkSettings, String> {
    if !matches!(core.phase, Phase::Idle | Phase::Failed) {
        return Err("native.disconnectToChangeNetwork".into());
    }
    settings.ensure_available()?;
    // Saving is the user's choice. Until then, an old file that still says IPv6
    // resolution is on is treated as off, so TUN does not black-hole the network.
    settings.tun.ipv6_chosen = true;
    storage::write_private(
        &dir.join("network-settings.json"),
        &serde_json::to_vec(&settings).map_err(|error| error.to_string())?,
    )?;
    if core.network.tun.kill_switch && !settings.tun.kill_switch {
        // Only an explicit save of "protection off" sends Release; reconnecting does not decide
        // that for the user.
        release_tun_guard(core)?;
    }
    core.network = settings.clone();
    core.push_log(msg(
        "log.networkSettingsSaved",
        &[
            ("address", text(settings.listen_address())),
            ("port", settings.proxy_port.into()),
        ],
    ));
    Ok(settings)
}

/// What a quit does: cut short a start in flight, then give the network back.
pub fn shutdown(state: &Mutex<Core>, interrupt: &AtomicBool) {
    probe::stop_all();
    // A quit during an in-flight connect must not wait out its 30 s listener timeout.
    interrupt.store(true, Ordering::SeqCst);
    // A normal exit lifts the protection; after a panic the core and proxy are still cleaned up,
    // but the firewall stays.
    match state.lock() {
        Ok(mut core) => {
            let _ = stop_core(&mut core);
        }
        Err(poisoned) => {
            let _ = stop_core_preserving_guard(&mut poisoned.into_inner());
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};

    struct RunningCore(Core);
    impl Drop for RunningCore {
        fn drop(&mut self) {
            let _ = stop_core(&mut self.0);
        }
    }

    #[test]
    fn requested_guard_without_confirmation_is_never_shown_as_blocking() {
        let mut core = Core::new();
        core.tun_guard = true;
        core.switch_guard = true;
        assert!(!core.snapshot().guarded && !core.snapshot().blocked);
        core.guard_confirmed = true;
        assert!(core.snapshot().guarded && core.snapshot().blocked);
        core.guard_confirmed = false;
        guard_notice(&mut core);
        assert!(!core.message.contains("native.tunGuardBlocking"));
    }
    #[test]
    fn internal_failure_cleanup_keeps_guard_intent_and_confirmation() {
        let mut core = Core::new();
        core.tun_guard = true;
        core.guard_confirmed = true;
        core.phase = Phase::Failed;
        stop_core_preserving_guard(&mut core).unwrap();
        assert!(core.tun_guard && core.snapshot().blocked);
    }

    #[test]
    fn failed_start_and_repeated_stop_do_not_leave_a_child() {
        let mut core = Core::new();
        assert!(start_core(&mut core, None).is_err());
        assert_eq!(core.phase, Phase::Idle);
        stop_core(&mut core).unwrap();
        stop_core(&mut core).unwrap();
        assert!(core.child.is_none());
        assert!(!core.auto_reconnect);
    }

    // A disconnect sets the interrupt before taking the lock; once the stop has completed the
    // flag has served its purpose and must not cancel the NEXT connect.
    #[test]
    fn stop_core_resets_a_pending_connect_interrupt() {
        let mut core = Core::new();
        core.interrupt.store(true, Ordering::SeqCst);
        core.phase = Phase::Reconnecting;
        stop_core(&mut core).unwrap();
        assert_eq!(core.phase, Phase::Idle);
        assert!(!core.interrupt.load(Ordering::SeqCst));
    }

    #[test]
    fn manual_disconnect_cancels_retries_and_persisted_intent() {
        let dir = tempfile::tempdir().unwrap();
        let mut core = Core::new();
        core.recovery_intent_path = Some(dir.path().join("connection-intent.json"));
        core.record_recovery_intent(true);
        core.phase = Phase::Reconnecting;
        queue_core_recovery(&mut core, "test crash".into());
        stop_core(&mut core).unwrap();
        assert_eq!(core.phase, Phase::Idle);
        assert!(!core.auto_reconnect);
        assert!(!core.recovery.due(Instant::now() + Duration::from_secs(60)));
        assert_eq!(
            fs::read(core.recovery_intent_path.unwrap()).unwrap(),
            b"false"
        );
    }

    #[test]
    fn repeated_short_core_runs_exhaust_recovery_and_clear_intent() {
        let dir = tempfile::tempdir().unwrap();
        let mut core = Core::new();
        core.recovery_intent_path = Some(dir.path().join("connection-intent.json"));
        core.record_recovery_intent(true);
        for _ in 0..5 {
            core.phase = Phase::Connected;
            handle_core_exit(&mut core, "crashed".into(), false);
            assert_eq!(core.phase, Phase::Reconnecting);
            assert!(core.auto_reconnect);
        }
        core.phase = Phase::Connected;
        handle_core_exit(&mut core, "crashed".into(), false);
        assert_eq!(core.phase, Phase::Failed);
        assert!(!core.auto_reconnect);
        assert_eq!(
            fs::read(core.recovery_intent_path.unwrap()).unwrap(),
            b"false"
        );
    }

    #[cfg(unix)]
    #[test]
    fn uncertain_child_status_is_stopped_and_reaped_before_retry() {
        let mut core = Core::new();
        let child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let pid = child.id();
        core.child = Some(CoreProcess::Local(child));
        core.phase = Phase::Connected;
        handle_core_exit(&mut core, "status unavailable".into(), true);
        assert!(core.child.is_none());
        assert_eq!(core.phase, Phase::Reconnecting);
        // This child has been reaped, so it is no longer in our process table.
        let result = Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(!result.success());
    }

    #[test]
    fn failed_proxy_cleanup_blocks_recovery_and_does_not_report_connected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proxy-backup.json");
        fs::write(&path, b"invalid backup").unwrap();
        let mut core = Core::new();
        core.proxy_backup_path = Some(path.clone());
        core.phase = Phase::Connected;
        handle_core_exit(&mut core, "crashed".into(), false);
        assert_eq!(core.phase, Phase::Failed);
        assert!(!core.auto_reconnect);
        assert!(path.exists());
        assert!(!core.recovery.due(Instant::now() + Duration::from_secs(60)));
    }

    #[test]
    fn rejects_occupied_port_before_spawning() {
        let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, r#"{"inbounds":[{"type":"mixed"}]}"#).unwrap();
        let mut core = Core::new();
        core.config_path = Some(path);
        core.network.proxy_port = occupied.local_addr().unwrap().port();
        assert!(start_core(&mut core, None).is_err());
        assert_eq!(core.phase, Phase::Failed);
        assert!(core.child.is_none());
    }

    #[test]
    #[ignore = "requires bundled sing-box; starts an isolated manual proxy with all traffic rejected"]
    fn external_probe_failure_keeps_real_core_alive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let reservation = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = reservation.local_addr().unwrap();
        drop(reservation);
        // Start the isolated core directly: it refuses every outbound request and skips the main
        // app's system-proxy conflict check. That is what lets this verify while another proxy is
        // in use on the machine, without touching the system proxy or the TUN.
        let config = serde_json::json!({
            "inbounds":[{"type":"mixed","listen":"127.0.0.1","listen_port":addr.port()}],
            "outbounds":[{"type":"direct","tag":"direct"}],
            "route":{"rules":[{"action":"reject"}],"final":"direct"}
        });
        storage::write_private(&path, config.to_string().as_bytes()).unwrap();
        let mut cmd = Command::new(resolve_binary().unwrap());
        let child = hide_console(&mut cmd).arg("run").arg("-c").arg(&path)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let mut running = RunningCore(Core::new());
        running.0.mode = "manual".into();
        running.0.child = Some(CoreProcess::Local(child));
        startup::wait_for_listener(addr, startup::LISTENER_TIMEOUT, || {
            running.0.child.as_mut().unwrap().try_wait()
        }).unwrap();
        assert!(verify_proxy_egress(&mut running.0, addr.port())
            .expect("external failures are advisory").is_some());
        assert!(running.0.child.as_mut().unwrap().try_wait().unwrap().is_none());
        assert!(TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok());
        stop_core(&mut running.0).unwrap();
        assert!(running.0.child.is_none());
    }

    #[test]
    #[ignore = "requires AIRPORT_TEST_PROFILE and a working real node"]
    fn real_node_custom_port_connect_disconnect() {
        let raw = fs::read_to_string(std::env::var("AIRPORT_TEST_PROFILE").unwrap()).unwrap();
        let mut config: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let nodes = config["outbounds"].as_array().unwrap();
        let preferred = std::env::var("AIRPORT_TEST_NODE").unwrap_or_default();
        let node = nodes
            .iter()
            .find(|node| node["tag"] == preferred && node["server"].is_string())
            .or_else(|| nodes.iter().find(|node| node["server"].is_string()))
            .unwrap();
        let tag = node["tag"].clone();
        config.as_object_mut().unwrap().remove("experimental");
        config["route"] = serde_json::json!({"final": tag});
        config["inbounds"] = serde_json::json!([{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":2080}]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        storage::write_private(&path, config.to_string().as_bytes()).unwrap();
        let reservation = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = reservation.local_addr().unwrap().port();
        drop(reservation);
        let mut running = RunningCore(Core::new());
        running.0.mode = "manual".into();
        running.0.network = NetworkSettings {
            proxy_port: port,
            allow_lan: true,
            ..Default::default()
        };
        running.0.config_path = Some(path.clone());
        running.0.proxy_backup_path = Some(dir.path().join("proxy-backup.json"));
        start_core(&mut running.0, None).expect("real proxy connection");
        assert_eq!(running.0.phase, Phase::Connected);
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["inbounds"][0]["listen"], "0.0.0.0");
        assert_eq!(saved["inbounds"][0]["listen_port"], port);
        check_proxy_egress(port).expect("HTTPS through custom mixed port");
        let exit = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(crate::network_info::query_exit_info(Some(port)))
            .expect("proxy exit IP query");
        assert!(exit.via_proxy);
        assert!(exit.ip.parse::<std::net::IpAddr>().is_ok());
        stop_core(&mut running.0).unwrap();
        assert_eq!(running.0.phase, Phase::Idle);
        assert!(running.0.child.is_none());
        assert!(TcpListener::bind(("0.0.0.0", port)).is_ok());
        assert!(!running.0.proxy_backup_path.as_ref().unwrap().exists());
    }
}
