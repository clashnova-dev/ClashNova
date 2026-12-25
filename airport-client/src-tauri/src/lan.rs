//! The addresses other devices on the network reach this computer by, read by the shared library.
use nova_core::lan_addresses::{discover, LanAddress};

#[tauri::command]
pub async fn get_lan_addresses() -> Result<Vec<LanAddress>, String> {
    tauri::async_runtime::spawn_blocking(discover)
        .await
        .map_err(|_| "native.networkInfoReadFailed".to_owned())?
}
