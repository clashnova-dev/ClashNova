//! Signature checking is Tauri's own. A mirror changes only where the download comes from; it
//! cannot change the built-in public key.
use crate::Core;
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State, Webview};
use tauri_plugin_updater::UpdaterExt;

fn mirror_url(base: &str, original: &reqwest::Url) -> Result<reqwest::Url, String> {
    let mut url = crate::custom_rules::http_url(base, true)?;
    if url.query().is_some() {
        return Err("customRules.invalidUrl".into());
    }
    let file = original
        .path_segments()
        .and_then(|parts| parts.last())
        .filter(|s| !s.is_empty())
        .ok_or("customRules.invalidUrl")?;
    // path_segments hands back already-encoded segments, and push would encode %20 again into
    // %2520. set_path keeps the existing escaping, which is what lets a file name with spaces,
    // non-ASCII characters or a + be downloaded from a mirror.
    url.set_path(&format!("{}/{}", url.path().trim_end_matches('/'), file));
    Ok(url)
}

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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mirror_preserves_encoded_installer_names() {
        for file in [
            "ClashNova%20Setup.exe",
            "%E6%B5%8B%E8%AF%95.app.tar.gz",
            "App+arm64.AppImage",
            "App%2520.exe",
        ] {
            let original =
                reqwest::Url::parse(&format!("https://source.example/{file}?download=1")).unwrap();
            assert_eq!(
                mirror_url("https://mirror.example/v1%20stable", &original)
                    .unwrap()
                    .as_str(),
                format!("https://mirror.example/v1%20stable/{file}")
            );
        }
    }
    #[test]
    fn installer_mirror_keeps_filename_and_prefix() {
        let original =
            reqwest::Url::parse("https://github.com/org/repo/releases/download/v1/App.exe")
                .unwrap();
        assert_eq!(
            mirror_url("https://mirror.example/releases/v1/", &original)
                .unwrap()
                .as_str(),
            "https://mirror.example/releases/v1/App.exe"
        );
        assert!(mirror_url("http://mirror.example/", &original).is_err());
        assert!(mirror_url("https://mirror.example/?token=x", &original).is_err());
    }
}
