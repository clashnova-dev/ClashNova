//! The cache flush lives in `nova_core::dns_repair`, shared with the NSH shell.

#[tauri::command]
pub async fn flush_dns_cache() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(nova_core::dns_repair::flush_dns_cache)
        .await
        .map_err(|error| error.to_string())?
}
