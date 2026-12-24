//! Connecting, the profile the core runs, and what the core reports. Commands, arguments and
//! results match the Tauri shell's, so the TypeScript side shares one contract with it.

use nova_core::connections;
use nova_core::engine;
use nova_core::network_info;
use nsh_core::prelude::*;
use tokio::sync::broadcast;

use crate::host::{events, host, json, started, Event, Forward};
use crate::off_thread;

/// A stage a connect in flight has reached.
#[derive(Debug, Clone, JsObject)]
pub struct Progress {
    /// Message key of the stage.
    pub stage: String,
    /// Milliseconds since the connect began.
    pub elapsed_ms: f64,
}

/// Feeds the events `pick` selects to `listener` until the returned function is called.
fn listen<T: JsValue + 'static>(listener: Callback<T>, pick: fn(Event) -> Option<T>) -> Stop {
    let mut receiver = events().subscribe();
    let task = spawn(async move {
        loop {
            match receiver.recv().await {
                Ok(event) => {
                    if let Some(value) = pick(event) {
                        listener.post(value);
                    }
                }
                // Only old states are dropped; the newest still arrives.
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    Stop::new(move || task.cancel())
}

/// The connection to the proxy.
#[module]
pub struct Connection;

#[module]
impl Connection {
    /// Restores what a crash left behind and starts watching the core.
    pub async fn start() -> Result<(), String> {
        host().await.map(|_| ())
    }

    /// Calls `listener` with each new state, as the JSON of a `Snapshot`.
    pub fn on_state(#[args(snapshot)] listener: Callback<String>, _cx: &mut ModuleCx) -> Stop {
        listen(listener, |event| match event {
            Event::State(json) => Some(json),
            _ => None,
        })
    }

    /// Calls `listener` with the current up and down rates each time they change.
    pub fn on_speed(#[args(speed)] listener: Callback<String>, _cx: &mut ModuleCx) -> Stop {
        listen(listener, |event| match event {
            Event::Speed(label) => Some(label),
            _ => None,
        })
    }

    /// Calls `listener` with each stage of a connect in flight.
    pub fn on_progress(#[args(progress)] listener: Callback<Progress>, _cx: &mut ModuleCx) -> Stop {
        listen(listener, |event| match event {
            Event::Progress { stage, elapsed_ms } => Some(Progress {
                stage,
                elapsed_ms: elapsed_ms as f64,
            }),
            _ => None,
        })
    }

    /// The JSON of the current `Snapshot`.
    pub async fn state() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&host.core()?.snapshot())).await
    }

    /// Connects in `system`, `tun` or `manual` mode; the JSON of the resulting `Snapshot`.
    pub async fn connect(mode: String) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.core()?;
            json(&engine::connect(&mut core, &Forward, mode)?)
        })
        .await
    }

    /// Disconnects, cutting short a connect that is still in flight.
    pub async fn disconnect() -> Result<String, String> {
        let host = host().await?;
        // Before waiting for the lock: the connect holds it through its long waits.
        host.interrupt
            .store(true, std::sync::atomic::Ordering::SeqCst);
        off_thread(move || {
            let mut core = host.core()?;
            json(&engine::disconnect(&mut core)?)
        })
        .await
    }

    /// Changes the takeover mode, or with `config` while connected, reloads that profile online.
    pub async fn set_mode(mode: String, config: Option<String>) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.core()?;
            engine::set_connection_mode(&mut core, &Forward, mode, config)
        })
        .await
    }

    /// Switches the exit node on the running core without dropping the connection.
    pub async fn select_node(tag: String, selector: Option<String>) -> Result<(), String> {
        let host = host().await?;
        background(async move { network_info::select_node(&host.core, tag, selector).await })
            .await
            .map_err(|e| e.to_string())?
    }

    /// The JSON of the node automatic selection is using, or `null`.
    pub async fn auto_selection() -> Result<String, String> {
        let host = host().await?;
        background(async move { json(&network_info::get_auto_selection(&host.core).await?) })
            .await
            .map_err(|e| e.to_string())?
    }

    /// The core's activity log, oldest first.
    pub async fn read_logs() -> Result<Vec<String>, String> {
        let host = host().await?;
        off_thread(move || Ok(host.core()?.snapshot().logs)).await
    }

    /// The JSON of the live rates, their last minute and the session totals.
    pub async fn traffic() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&connections::traffic(&host.monitor, &host.samples)?)).await
    }

    /// Says whether a page showing the connections (`summary` or `details`) is on screen.
    pub async fn watch(kind: String, on: bool, ticket: f64) -> Result<(), String> {
        let host = host().await?;
        host.interest.set(&kind, on, ticket as u64)
    }

    /// Stops the core and gives the network back, as a quit does.
    pub async fn shutdown() -> Result<(), String> {
        let Some(host) = started() else {
            return Ok(());
        };
        off_thread(move || {
            // The supervisor hears first, so that a quit cut short is not taken for a crash.
            let marked = host.watchdog.stop();
            engine::shutdown(&host.core, &host.interrupt);
            marked
        })
        .await
    }

    /// Whether a crash left a connection to restore. Says yes once, after any session the dead
    /// process held on the network service has lapsed.
    pub async fn take_crash_recovery() -> Result<bool, String> {
        let host = host().await?;
        off_thread(move || host.watchdog.recovery_due(&host.core)).await
    }
}

/// The profile the core runs.
#[module]
pub struct Profile;

#[module]
impl Profile {
    /// Saves the profile the next connect runs.
    pub async fn save(config: String) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.idle_core()?;
            engine::save_profile(&mut core, &host.dir, &config)
        })
        .await
    }

    /// Keeps the saved profile in step with a switch made while connected.
    pub async fn mirror(config: String) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.idle_core()?;
            engine::mirror_profile(&mut core, &host.dir, &config)
        })
        .await
    }

    /// Disconnects and forgets the saved profile.
    pub async fn clear() -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.core()?;
            engine::clear_profile(&mut core)
        })
        .await
    }
}
