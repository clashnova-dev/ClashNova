//! The native side of the NSH shell: what TSX may ask of the Rust core. Everything here is a thin
//! wrapper; the behaviour lives in `nova-core`, which the Tauri shell builds on too.

mod connection;
mod connections;
mod host;
mod lan;
mod network;
mod probe;
mod settings;
mod updates;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use nova_core::{paths, sidecar, subscription_sources, subscription_validation, subscriptions};
use nsh_core::prelude::*;

/// Whose files this shell reads and writes. It has a directory of its own while it is being
/// built, so that running it never touches the installed app's data, and takes over
/// `paths::APP_ID` when it replaces the Tauri shell.
const DATA_ID: &str = "dev.airport.client.nsh";
/// The entry of `assets` in `nsh.json` that ships the helper programs.
const HELPERS: &str = "assets/bin";

#[native_module("clashnova-native")]
fn native(registry: &mut Registry) {
    registry.module::<Subscriptions>();
    registry.module::<connection::Connection>();
    registry.module::<connection::Profile>();
    registry.module::<network::Network>();
    registry.module::<probe::Probe>();
    registry.module::<connections::Connections>();
    registry.module::<settings::Settings>();
    registry.module::<settings::Rules>();
    registry.module::<settings::Desktop>();
    registry.module::<lan::LanTransfer>();
    registry.module::<updates::Updates>();
}

/// A downloaded subscription.
#[derive(Debug, Clone, JsObject)]
pub struct Download {
    /// The response body.
    pub raw: String,
    /// The `subscription-userinfo` header, which carries the traffic quota.
    pub userinfo: Option<String>,
}

/// How to fetch a provider that a subscription refers to.
#[derive(Debug, Clone, JsObject)]
pub struct ProviderOptions {
    /// Request headers the subscription asks for.
    pub headers: BTreeMap<String, String>,
    /// How long a cached copy stays fresh, in seconds.
    pub max_age: f64,
    /// Download even when the cached copy is fresh.
    pub force: bool,
    /// `mrs` for compiled rule sets.
    pub format: Option<String>,
    /// `domain` or `ipcidr`, for compiled rule sets.
    pub behavior: Option<String>,
    /// Largest accepted size in bytes.
    pub size_limit: Option<f64>,
}

/// The packaged app's `nsh/assets`, seen from the directory of its executable: the files
/// `nsh.json` lists, under their own paths, and the updater's configuration.
fn asset_dirs_beside(exe_dir: &Path) -> [PathBuf; 2] {
    [
        // macOS: Contents/MacOS/<app> beside Contents/Resources.
        exe_dir.join("../Resources/nsh/assets"),
        exe_dir.join("nsh/assets"),
    ]
}

fn asset_dirs() -> Vec<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(asset_dirs_beside))
        .map(Vec::from)
        .unwrap_or_default()
}

/// Where a packaged app keeps its helper programs: `nsh.json` ships `assets/bin`. Development
/// runs also find them in the source tree.
fn resource_dirs() -> Vec<PathBuf> {
    asset_dirs()
        .into_iter()
        .map(|assets| assets.join(HELPERS))
        .collect()
}

/// The core blocks on the network and on child processes, so its calls run off the UI thread.
async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(work).await.map_err(|e| e.to_string())?
}

/// Downloading, converting and checking subscriptions.
#[module]
pub struct Subscriptions;

#[module]
impl Subscriptions {
    /// The saved subscription list as JSON; `null` when nothing was ever saved.
    pub async fn load() -> Result<String, String> {
        off_thread(move || {
            subscriptions::load_file(&paths::config_dir(DATA_ID)?.join("subscriptions.json"))
        })
        .await
    }

    /// Writes the list and the original text of each entry, privately and atomically.
    pub async fn save(data: String) -> Result<(), String> {
        off_thread(move || subscription_sources::save(&paths::config_dir(DATA_ID)?, &data)).await
    }

    /// Downloads the subscription at an address the user gave.
    pub async fn fetch(url: String) -> Result<Download, String> {
        let download = off_thread(move || subscriptions::fetch(url)).await?;
        Ok(Download {
            raw: download.raw,
            userinfo: download.userinfo,
        })
    }

    /// The text of a provider, from the cache or downloaded.
    pub async fn provider(url: String, options: ProviderOptions) -> Result<String, String> {
        off_thread(move || {
            let dir = paths::config_dir(DATA_ID)?.join("subscription-providers");
            let request = subscriptions::ProviderRequest {
                url,
                headers: options.headers,
                max_age: options.max_age as u64,
                force: options.force,
                format: options.format,
                behavior: options.behavior,
                size_limit: options.size_limit.map(|limit| limit as u64),
            };
            subscriptions::fetch_provider(&dir, request, &resource_dirs())
        })
        .await
    }

    /// Turns share links into sing-box outbounds with the bundled converter.
    pub async fn convert(raw: String) -> Result<String, String> {
        off_thread(move || subscriptions::convert(&raw, &resource_dirs())).await
    }

    /// Has the bundled core check a profile without starting it.
    pub async fn validate(config: String) -> Result<(), String> {
        off_thread(move || {
            let core = sidecar::resolve("airport-core", &resource_dirs())?;
            subscription_validation::validate(&core, &config)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `nsh package` copies what `nsh.json` lists to `nsh/assets/<the path as listed>`.
    #[test]
    fn helpers_are_looked_for_where_the_package_puts_them() {
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("../../../nsh.json")).unwrap();
        assert_eq!(manifest["assets"], serde_json::json!([HELPERS]));
        for (executable, assets) in [
            ("App.app/Contents/MacOS", "../Resources/nsh/assets"),
            ("App", "nsh/assets"),
        ] {
            let dir = Path::new(executable);
            assert!(asset_dirs_beside(dir).contains(&dir.join(assets)));
        }
    }
}
