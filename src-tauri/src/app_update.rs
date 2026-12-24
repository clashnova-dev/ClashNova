//! Signature checking is Tauri's own. A mirror changes only where the download comes from; it
//! cannot change the built-in public key.
use crate::Core;
use nova_core::app_update::mirror_url;
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State, Webview};
use tauri_plugin_updater::UpdaterExt;

#[tauri::command]
pub async fn check_app_update(
    webview: Webview,
    state: State<'_, Arc<Mutex<Core>>>,
    endpoint: String,
    download_base: String,
    via_proxy: bool,
) -> Result<Option<Value>, String> {
    let proxy = {
        let core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        crate::custom_rules::proxy_address(&core, via_proxy)?
    };
    let app = webview.app_handle().clone();
    let mut builder = webview
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .on_before_exit(move || {
            // The Windows installer calls process::exit outright, so Tauri's usual Exit callback
            // never runs.
            if let Some(guard) = app.try_state::<crate::watchdog::Guard>() {
                if let Err(error) = guard.stop() {
                    log::error!("Could not mark updater exit: {error}");
                }
            }
            crate::probe::stop_all();
        });
    if !endpoint.trim().is_empty() {
        builder = builder
            .endpoints(vec![crate::custom_rules::http_url(endpoint.trim(), true)?])
            .map_err(|e| e.to_string())?;
    }
    if let Some(proxy) = proxy {
        builder = builder.proxy(reqwest::Url::parse(&proxy).map_err(|e| e.to_string())?);
    } else {
        builder = builder.no_proxy();
    }
    if !download_base.trim().is_empty() {
        crate::custom_rules::http_url(download_base.trim(), true)?;
    }
    let Some(mut update) = builder
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if !download_base.trim().is_empty() {
        update.download_url = mirror_url(download_base.trim(), &update.download_url)?;
    }
    let metadata = json!({"currentVersion":update.current_version,"version":update.version,"body":update.body,"rawJson":update.raw_json});
    let rid = webview.resources_table().add(update);
    let mut result = metadata;
    result["rid"] = json!(rid);
    Ok(Some(result))
}
