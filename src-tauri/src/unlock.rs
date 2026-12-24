//! The unlock checks live in `nova_core::unlock`, shared with the NSH shell.

use nova_core::unlock::{self, UnlockReport};
use std::sync::{Arc, Mutex};
use tauri::State;

use crate::Core;

#[tauri::command]
pub fn unlock_cancel() {
    unlock::cancel();
}

#[tauri::command]
pub async fn unlock_check(
    state: State<'_, Arc<Mutex<Core>>>,
    node_id: String,
    services: Vec<String>,
    refresh: bool,
) -> Result<UnlockReport, String> {
    unlock::check(state.inner(), node_id, services, refresh).await
}

#[tauri::command]
pub async fn probe_unlock(
    session: String,
    tag: String,
    services: Vec<String>,
) -> Result<UnlockReport, String> {
    unlock::probe_services(session, tag, services).await
}
