//! Network settings, the proxy port, the exit address and the privileged network service.

use nova_core::network_settings::NetworkSettings;
use nova_core::{dns_repair, engine, port_reclaim, tun_service};
use nova_core::{lan_addresses, network_info, stun};
use nsh_core::prelude::*;

use crate::host::{host, json, Host};
use crate::off_thread;

fn service_path(host: &Host) -> std::path::PathBuf {
    host.dir.join("tun-service.json")
}

/// Network settings and checks.
#[module]
pub struct Network;

#[module]
impl Network {
    /// The JSON of the saved `NetworkSettings`.
    pub async fn settings() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&host.idle_core()?.network)).await
    }

    /// Saves `NetworkSettings` given as JSON and returns what was kept.
    pub async fn save_settings(settings: String) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let settings: NetworkSettings =
                serde_json::from_str(&settings).map_err(|e| e.to_string())?;
            let mut core = host.idle_core()?;
            json(&engine::save_network_settings(
                &mut core, &host.dir, settings,
            )?)
        })
        .await
    }

    /// The JSON of what holds the proxy port and may be released, or `null`.
    pub async fn inspect_port() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let core = host.idle_core()?;
            json(&port_reclaim::inspect_idle(&core, &host.reclaimer)?)
        })
        .await
    }

    /// The state of the system's proxy settings, as a message key.
    pub async fn proxy_diagnostics() -> Result<String, String> {
        off_thread(engine::diagnose_system_proxy).await
    }

    /// The JSON of the addresses other devices on the network reach this computer by.
    pub async fn lan_addresses() -> Result<String, String> {
        off_thread(|| json(&lan_addresses::discover()?)).await
    }

    /// Stops what `inspect_port` reported; `token` confirms it is still the same process.
    pub async fn release_port(token: String) -> Result<(), String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.idle_core()?;
            port_reclaim::release_idle(&mut core, &host.reclaimer, &token)
        })
        .await
    }

    /// The JSON of the public address traffic leaves from; `via_proxy` is the path expected.
    pub async fn exit_info(via_proxy: Option<bool>) -> Result<String, String> {
        let host = host().await?;
        background(async move { json(&network_info::get_exit_info(&host.core, via_proxy).await?) })
            .await
            .map_err(|e| e.to_string())?
    }

    /// The JSON of the connectivity and privacy observations (`NetworkCheck`).
    pub async fn check() -> Result<String, String> {
        let host = host().await?;
        background(async move { json(&network_info::network_check(&host.core).await?) })
            .await
            .map_err(|e| e.to_string())?
    }

    /// The JSON of what a STUN server sees this computer's UDP come from, as a browser's WebRTC
    /// would learn it. `VITE_WEBRTC_STUN_URL` names the server at build time, as for the original.
    pub async fn stun() -> Result<String, String> {
        let url = option_env!("VITE_WEBRTC_STUN_URL").unwrap_or("stun:stun.cloudflare.com:3478");
        off_thread(move || json(&stun::observe(url, std::time::Duration::from_secs(4)))).await
    }

    /// Clears the system's DNS cache; it may ask for a password.
    pub async fn flush_dns() -> Result<(), String> {
        off_thread(dns_repair::flush_dns_cache).await
    }

    /// The JSON of the network service's `TunStatus`.
    pub async fn tun_status() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&tun_service::status(&service_path(host)))).await
    }

    /// Installs or repairs the network service; the system asks for administrator rights.
    pub async fn install_tun() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&tun_service::install(&service_path(host), &host.core)?)).await
    }

    /// Removes the network service.
    pub async fn uninstall_tun() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&tun_service::uninstall(&service_path(host), &host.core)?)).await
    }
}
