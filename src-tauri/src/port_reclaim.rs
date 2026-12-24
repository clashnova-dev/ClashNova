//! Commands for releasing a port a previous core still holds; the work is in nova-core.
use crate::Core;
use nova_core::port_reclaim::{self, Conflict};
pub use nova_core::port_reclaim::Reclaimer;
use std::sync::{Arc, Mutex};
use tauri::State;

#[tauri::command]
pub async fn inspect_proxy_port(
    core: State<'_, Arc<Mutex<Core>>>,
    reclaimer: State<'_, Arc<Reclaimer>>,
) -> Result<Option<Conflict>, String> {
    let core = core.inner().clone();
    let reclaimer = reclaimer.inner().clone();
    crate::blocking(move || {
        let core = core.lock().map_err(|_| "native.connectionBusy")?;
        port_reclaim::inspect_idle(&core, &reclaimer)
    })
    .await
}

#[tauri::command]
pub async fn release_proxy_port(
    core: State<'_, Arc<Mutex<Core>>>,
    reclaimer: State<'_, Arc<Reclaimer>>,
    token: String,
) -> Result<(), String> {
    let core = core.inner().clone();
    let reclaimer = reclaimer.inner().clone();
    crate::blocking(move || {
        let mut core = core.lock().map_err(|_| "native.connectionBusy")?;
        port_reclaim::release_idle(&mut core, &reclaimer, &token)
    })
    .await
}
