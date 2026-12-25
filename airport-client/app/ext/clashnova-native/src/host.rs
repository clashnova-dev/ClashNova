//! The one running core and everything that watches it, set up on first use.

use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc, Mutex, MutexGuard, OnceLock};

use nova_core::connections::{self, Interest, Monitor};
use nova_core::engine::{self, Core, Events, Snapshot};
use nova_core::message::{msg, text};
use nova_core::port_reclaim::Reclaimer;
use nova_core::settings_store::SettingsStore;
use nova_core::{paths, sidecar, traffic, watchdog};
use nsh_core::prelude::*;
use tokio::sync::broadcast;

use crate::{off_thread, resource_dirs, DATA_ID};

/// While this shell runs beside the installed app it keeps to a port of its own: connecting
/// reclaims a port held by a core with our program name, which would be the installed app's.
const DEVELOPMENT_PROXY_PORT: u16 = 2081;

/// What the core reports without being asked.
#[derive(Clone)]
pub enum Event {
    /// A `Snapshot`, as JSON.
    State(String),
    Progress {
        stage: String,
        elapsed_ms: u64,
    },
    /// The rates to show beside the tray icon; empty while there are none.
    Speed(String),
}

pub fn events() -> &'static broadcast::Sender<Event> {
    static EVENTS: OnceLock<broadcast::Sender<Event>> = OnceLock::new();
    EVENTS.get_or_init(|| broadcast::channel(64).0)
}

/// Puts what the connection engine reports on the channel the listeners read.
pub struct Forward;

impl Events for Forward {
    fn state(&self, snapshot: Snapshot) {
        if let Ok(json) = serde_json::to_string(&snapshot) {
            let _ = events().send(Event::State(json));
        }
    }
    fn progress(&self, stage: &str, elapsed_ms: u64) {
        let _ = events().send(Event::Progress {
            stage: stage.to_owned(),
            elapsed_ms,
        });
    }
}

pub struct Host {
    /// Where the profile, network settings and proxy backup are kept.
    pub dir: PathBuf,
    pub core: Arc<Mutex<Core>>,
    /// Set before waiting for the core lock, so a connect in flight lets go of it.
    pub interrupt: Arc<AtomicBool>,
    pub samples: traffic::Sample,
    pub monitor: Arc<Mutex<Monitor>>,
    pub interest: Arc<Interest>,
    pub reclaimer: Reclaimer,
    /// Client preferences, among them the per-application policies.
    pub settings: SettingsStore,
    /// Restarts the app after a crash and remembers that it was connected.
    pub watchdog: watchdog::Guard,
}

impl Host {
    /// The core, waiting for whatever holds it.
    pub fn core(&self) -> Result<MutexGuard<'_, Core>, String> {
        self.core.lock().map_err(|e| e.to_string())
    }

    /// The core, or `native.connectionBusy` while a connect or a switch holds it.
    pub fn idle_core(&self) -> Result<MutexGuard<'_, Core>, String> {
        self.core
            .try_lock()
            .map_err(|_| "native.connectionBusy".into())
    }

    /// Runs on a blocking thread of the runtime, which the tasks spawned here need.
    fn start(dir: PathBuf, data: PathBuf) -> Self {
        sidecar::set_resource_dirs(resource_dirs());
        let mut core = Core::new();
        core.push_log("log.logRetention");
        // The framework owns this process's entry point, so the supervisor is a program of its
        // own, shipped beside the other helpers.
        let supervisor = sidecar::resolve("nova-watchdog", &resource_dirs());
        let watchdog = watchdog::Guard::start(&dir, supervisor).unwrap_or_else(|error| {
            core.push_log(msg("recovery.supervisorFailed", &[("error", text(error))]));
            watchdog::Guard::disabled()
        });
        engine::initialize(&mut core, &dir);
        if DATA_ID != paths::APP_ID && !dir.join("network-settings.json").exists() {
            core.network.proxy_port = DEVELOPMENT_PROXY_PORT;
        }
        let interrupt = core.interrupt.clone();
        let logs = core.logs.clone();
        let core = Arc::new(Mutex::new(core));
        engine::watch_child(Arc::new(Forward), core.clone());
        let samples = traffic::Sample::default();
        // Sampled four times a second; only a changed reading is sent on.
        let mut shown = String::new();
        background(traffic::follow(
            core.clone(),
            samples.clone(),
            logs,
            move |speed| {
                let label = speed.map(traffic::Speed::label).unwrap_or_default();
                if label != shown {
                    shown.clone_from(&label);
                    let _ = events().send(Event::Speed(label));
                }
            },
        ));
        let monitor = Arc::new(Mutex::new(Monitor::default()));
        let interest = Arc::new(Interest::default());
        // The pages say when they are on screen, so there is nothing more to ask here.
        background(connections::follow(
            core.clone(),
            monitor.clone(),
            interest.clone(),
            || true,
        ));
        let settings = SettingsStore::open(data.join("airport-settings.json"));
        Host {
            settings,
            watchdog,
            dir,
            core,
            interrupt,
            samples,
            monitor,
            interest,
            reclaimer: Reclaimer::default(),
        }
    }
}

static HOST: OnceLock<Host> = OnceLock::new();

/// Starts the host on first use: restores the system proxy a crash left behind, then watches the
/// core and samples its traffic for as long as the app runs.
pub async fn host() -> Result<&'static Host, String> {
    if let Some(host) = HOST.get() {
        return Ok(host);
    }
    off_thread(|| {
        let dir = paths::config_dir(DATA_ID)?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let data = paths::data_dir(DATA_ID)?;
        Ok(HOST.get_or_init(|| Host::start(dir, data)))
    })
    .await
}

/// The host, if anything has started it.
pub fn started() -> Option<&'static Host> {
    HOST.get()
}

/// A result in the form the Tauri shell's commands return it.
pub fn json(value: &impl serde::Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}
