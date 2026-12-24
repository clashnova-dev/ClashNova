//! The preference file as the WebView reads and writes it.
pub use nova_core::settings_store::SettingsStore;
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn get_client_setting(
    state: State<'_, Arc<SettingsStore>>,
    key: String,
) -> Result<Option<Value>, String> {
    let store = state.inner().clone();
    crate::blocking(move || store.get(&key)).await
}
#[tauri::command]
pub async fn set_client_setting(
    state: State<'_, Arc<SettingsStore>>,
    key: String,
    value: Value,
) -> Result<(), String> {
    let store = state.inner().clone();
    crate::blocking(move || store.set(&key, value)).await
}
