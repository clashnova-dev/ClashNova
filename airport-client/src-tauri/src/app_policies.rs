use crate::{settings_store::SettingsStore, Core};
use nova_core::app_policies::{set_policy, PolicyResult};
use std::sync::{Arc, Mutex};
use tauri::State;

#[tauri::command]
pub async fn set_application_policy(
    core: State<'_, Arc<Mutex<Core>>>,
    store: State<'_, Arc<SettingsStore>>,
    app: String,
    policy: String,
) -> Result<PolicyResult, String> {
    let core = core.inner().clone();
    let store = store.inner().clone();
    crate::blocking(move || {
        let mut core = core.lock().map_err(|_| "native.connectionBusy")?;
        set_policy(&mut core, &store, app, policy)
    })
    .await
}

