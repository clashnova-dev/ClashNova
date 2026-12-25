//! Live rates for the tray; the sampling itself is in nova-core and keeps working when the
//! webview is hidden.
use crate::{tray, Core};
pub use nova_core::traffic::{Sample, Speed, TrafficState};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

pub fn start(app: AppHandle, core: Arc<Mutex<Core>>) {
    let sample: Sample = Arc::default();
    app.manage(sample.clone());
    let logs = core.lock().expect("fresh core lock").logs.clone();
    tauri::async_runtime::spawn(nova_core::traffic::follow(core, sample, logs, move |speed| {
        let controls = app.state::<tray::Controls>();
        // UI calls must happen without the core mutex: connecting and exiting
        // may hold it while doing IO. Updates are deduplicated in the tray.
        let _ = controls.render_speed(&app, controls.speed_enabled(), speed);
    }));
}
