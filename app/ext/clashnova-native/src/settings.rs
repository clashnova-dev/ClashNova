//! The client's preference file, and the rule sets the user imports.

use nova_core::{custom_rules, legacy_autostart, paths, process, shortcuts};
use nsh_core::prelude::*;

use crate::host::{host, json};
use crate::{off_thread, DATA_ID};

/// The values the client keeps between runs, under the keys the store allows.
#[module]
pub struct Settings;

#[module]
impl Settings {
    /// The JSON stored under `key`, `null` when nothing is.
    pub async fn get(key: String) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&host.settings.get(&key)?)).await
    }

    /// Stores the JSON `value` under `key`.
    pub async fn set(key: String, value: String) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let value = serde_json::from_str(&value).map_err(|e| e.to_string())?;
            host.settings.set(&key, value)
        })
        .await
    }
}

fn parse_shortcuts(config: &str) -> Result<shortcuts::Config, String> {
    serde_json::from_str(config).map_err(|_| "native.shortcutInvalid".into())
}

/// The app's own folder and its keyboard shortcuts.
#[module]
pub struct Desktop;

#[module]
impl Desktop {
    /// The account server this build was given (`VITE_DEFAULT_SERVER`, as for the original), or
    /// empty.
    pub async fn server_address() -> Result<String, String> {
        Ok(option_env!("VITE_DEFAULT_SERVER")
            .unwrap_or_default()
            .trim()
            .to_string())
    }

    /// Removes the login entry the Tauri shell registered, and says whether there was one. A
    /// build with a directory of its own leaves the installed app's entry alone.
    pub async fn remove_legacy_autostart() -> Result<bool, String> {
        if DATA_ID != paths::APP_ID {
            return Ok(false);
        }
        off_thread(legacy_autostart::remove).await
    }

    /// Puts the app's window titled `title` back above the Windows taskbar.
    pub async fn raise_window(title: String) -> Result<(), String> {
        nova_core::window_raise::raise(&title);
        Ok(())
    }

    /// The folder with the configuration, the crash logs and the service's runtime log.
    pub async fn log_directory() -> Result<String, String> {
        let host = host().await?;
        Ok(host.dir.to_string_lossy().into_owned())
    }

    /// Shows that folder in the system's file manager.
    pub async fn open_log_directory() -> Result<(), String> {
        let host = host().await?;
        off_thread(move || process::open_directory(&host.dir)).await
    }

    /// The JSON of the saved shortcuts; `error` says why the defaults stand in for them.
    pub async fn shortcuts() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let loaded = shortcuts::load(&host.dir);
            let error = loaded.as_ref().err().cloned();
            json(&serde_json::json!({
                "config": loaded.unwrap_or_default(),
                "error": error,
            }))
        })
        .await
    }

    /// Refuses shortcuts, given as JSON, that could not be registered.
    pub async fn check_shortcuts(config: String) -> Result<(), String> {
        off_thread(move || shortcuts::validate(&parse_shortcuts(&config)?)).await
    }

    /// Saves shortcuts given as JSON.
    pub async fn save_shortcuts(config: String) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || shortcuts::save(&host.dir, &parse_shortcuts(&config)?)).await
    }
}

/// Rule sets the user brings.
#[module]
pub struct Rules;

#[module]
impl Rules {
    /// Reads a rule set from `url` (through the running core with `via_proxy`), or from the
    /// `bytes` of the file called `name`; has the core check it and keeps the original. The JSON
    /// of what it holds.
    pub async fn import(
        url: Option<String>,
        via_proxy: bool,
        name: Option<String>,
        bytes: Option<Vec<u8>>,
    ) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let dir = host.dir.join("custom-rule-sources");
            let Some(url) = url else {
                let bytes = bytes.ok_or("customRules.invalidFile")?;
                return json(&custom_rules::import_bytes(
                    name.unwrap_or_default(),
                    &bytes,
                    &dir,
                )?);
            };
            let proxy = custom_rules::proxy_address(&*host.idle_core()?, via_proxy)?;
            json(&custom_rules::import(Some(url), proxy, None, &dir)?)
        })
        .await
    }
}
