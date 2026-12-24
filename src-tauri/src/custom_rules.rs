//! Rule sets the user imported themselves: the file picker and the command around the shared
//! import.
use crate::Core;
use nova_core::custom_rules::{import, ImportedRules};
pub(crate) use nova_core::custom_rules::{http_url, proxy_address};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn import_custom_rules(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    url: Option<String>,
    via_proxy: bool,
) -> Result<Option<ImportedRules>, String> {
    let proxy = {
        let core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        proxy_address(&core, via_proxy && url.is_some())?
    };
    let local = if url.is_none() {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .add_filter(
                "Rule sets",
                &["srs", "json", "jsonc", "yaml", "yml", "txt", "list", "mrs"],
            )
            .pick_file(move |path| {
                let _ = tx.send(path);
            });
        let Some(path) = rx.await.map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        Some(path.into_path().map_err(|e| e.to_string())?)
    } else {
        None
    };
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("custom-rule-sources");
    crate::blocking(move || import(url, proxy, local, &dir).map(Some)).await
}
