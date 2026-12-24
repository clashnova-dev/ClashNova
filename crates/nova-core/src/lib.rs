//! Host-independent core of the ClashNova desktop client. The Tauri shell and the NSH shell both
//! build on this crate, so nothing here may depend on either of them.

pub mod app_icons;
pub mod app_policies;
pub mod app_update;
pub mod connection;
pub mod connections;
pub mod conversion;
pub mod custom_rules;
pub mod dns_repair;
pub mod engine;
pub mod lan;
pub mod lan_addresses;
pub mod legacy_autostart;
pub mod message;
pub mod mode_switch;
pub mod network_info;
pub mod network_settings;
pub mod paths;
pub mod port_reclaim;
pub mod probe;
pub mod process;
pub mod provider_cache;
pub mod proxy_conflict;
pub mod recovery;
pub mod settings_store;
pub mod shortcuts;
pub mod sidecar;
pub mod startup;
pub mod storage;
pub mod stun;
pub mod subscription_sources;
pub mod subscription_url;
pub mod subscription_validation;
pub mod subscriptions;
pub mod traffic;
pub mod tun;
pub mod tun_service;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub mod unix_proxy;
pub mod unlock;
pub mod watchdog;
pub mod window_raise;

pub use process::hide_console;
