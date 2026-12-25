pub(crate) use nova_core::engine::{resolve_binary, Core};
pub(crate) use nova_core::{
    connection, message, probe, storage, subscription_sources,
    subscription_validation, subscriptions,
};
mod app_policies;
mod app_update;
mod connections;
mod custom_rules;
mod dns_repair;
mod external_url;
mod lan;
mod lan_transfer;
mod network_info;
mod notifications;
mod port_reclaim;
mod quality_report;
mod settings_store;
mod shortcuts;
mod speed_window;
mod tray;
mod tray_speed;
mod tun_service;
mod unlock;
pub use nova_core::watchdog;

use message::{msg, text};
use nova_core::engine::{self, Snapshot};
use nova_core::network_settings::NetworkSettings;
use std::fs;
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::WindowEvent;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_log::{Target, TargetKind};
use tray::sync_tray;

/// Forwards what the connection engine reports to the webview.
pub(crate) struct WebEvents(pub(crate) AppHandle);

impl engine::Events for WebEvents {
    fn state(&self, snapshot: Snapshot) {
        let _ = self.0.emit("connection://state", snapshot);
    }
    fn progress(&self, stage: &str, elapsed_ms: u64) {
        let _ = self.0.emit(
            "connection://progress",
            serde_json::json!({"stage": stage, "elapsedMs": elapsed_ms}),
        );
    }
}

/// Run a blocking closure on the blocking thread pool, flattening the join error into the
/// closure's own `Result<_, String>`. This is the shared tail every async command spells out.
/// Commands that stay sync run on the MAIN thread (Tauri 2), where any file write, lock wait
/// or process kill stalls every window and the tray — most visibly as jank on Windows.
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn connection_state(state: State<'_, Arc<Mutex<Core>>>) -> Result<Snapshot, String> {
    let state = state.inner().clone();
    blocking(move || {
        state
            .lock()
            .map(|core| core.snapshot())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn read_logs(state: State<'_, Arc<Mutex<Core>>>) -> Result<Vec<String>, String> {
    let state = state.inner().clone();
    blocking(move || {
        state
            .lock()
            .map(|core| core.snapshot().logs)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
fn load_network_settings(state: State<Arc<Mutex<Core>>>) -> Result<NetworkSettings, String> {
    let core = state.try_lock().map_err(|_| "native.connectionBusy")?;
    Ok(core.network.clone())
}

#[tauri::command]
async fn save_network_settings(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    settings: NetworkSettings,
) -> Result<NetworkSettings, String> {
    let state = state.inner().clone();
    blocking(move || {
        let dir = app.path().app_config_dir().map_err(|error| error.to_string())?;
        let mut core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        engine::save_network_settings(&mut core, &dir, settings)
    })
    .await
}

#[tauri::command]
async fn proxy_diagnostics() -> Result<String, String> {
    blocking(engine::diagnose_system_proxy).await
}

#[tauri::command]
async fn begin_probe(config: String, tags: Vec<String>) -> Result<String, String> {
    blocking(move || probe::begin(config, tags)).await
}
#[tauri::command]
async fn probe_delay(session: String, tag: String) -> Result<probe::DelayResult, String> {
    blocking(move || probe::delay(session, tag)).await
}
#[tauri::command]
async fn probe_speed(
    app: AppHandle,
    session: String,
    tag: String,
) -> Result<probe::SpeedResult, String> {
    blocking(move || {
        probe::speed(session, tag, move |mbps, bytes| {
            let _ = app.emit(
                "probe://speed",
                serde_json::json!({"mbps": mbps, "bytes": bytes}),
            );
        })
    })
    .await
}
#[tauri::command]
async fn probe_speed_up(
    app: AppHandle,
    session: String,
    tag: String,
) -> Result<probe::SpeedResult, String> {
    blocking(move || {
        probe::speed_up(session, tag, move |mbps, bytes| {
            let _ = app.emit(
                "probe://speed-up",
                serde_json::json!({"mbps": mbps, "bytes": bytes}),
            );
        })
    })
    .await
}
#[tauri::command]
async fn end_probe(session: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || probe::end(&session))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn probe_node(host: String, port: u16) -> Result<u32, String> {
    if host.is_empty() || host.len() > 253 || port == 0 {
        return Err("native.nodeAddressInvalid".into());
    }
    blocking(move || {
        let started = Instant::now();
        let addresses = (host.as_str(), port)
            .to_socket_addrs()
            .map_err(|err| msg("native.nodeResolveFailed", &[("error", text(err))]))?;
        for address in addresses.take(4) {
            if TcpStream::connect_timeout(&address, Duration::from_millis(900)).is_ok() {
                return Ok(started.elapsed().as_millis().min(u32::MAX as u128) as u32);
            }
        }
        Err("native.nodeConnectTimeout".into())
    })
    .await
}

#[tauri::command]
async fn fetch_subscription(url: String) -> Result<String, String> {
    Ok(fetch_subscription_details(url).await?.raw)
}

#[tauri::command]
async fn fetch_subscription_details(
    url: String,
) -> Result<subscriptions::SubscriptionDownload, String> {
    blocking(move || subscriptions::fetch(url)).await
}

#[tauri::command]
async fn fetch_provider(
    app: AppHandle,
    url: String,
    headers: std::collections::BTreeMap<String, String>,
    max_age: u64,
    force: bool,
    format: Option<String>,
    behavior: Option<String>,
    size_limit: Option<u64>,
) -> Result<String, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("subscription-providers");
    let request = subscriptions::ProviderRequest {
        url,
        headers,
        max_age,
        force,
        format,
        behavior,
        size_limit,
    };
    blocking(move || subscriptions::fetch_provider(&dir, request, &[])).await
}

#[tauri::command]
async fn validate_subscription(config: String) -> Result<(), String> {
    blocking(move || subscription_validation::validate(&resolve_binary()?, &config)).await
}

#[tauri::command]
async fn convert_subscription(raw: String) -> Result<String, String> {
    blocking(move || subscriptions::convert(&raw, &[])).await
}

#[tauri::command]
async fn load_subscriptions(app: AppHandle) -> Result<String, String> {
    blocking(move || {
        let path = app
            .path()
            .app_config_dir()
            .map_err(|err| err.to_string())?
            .join("subscriptions.json");
        subscriptions::load_file(&path)
    })
    .await
}

#[tauri::command]
async fn save_subscriptions(app: AppHandle, data: String) -> Result<(), String> {
    blocking(move || {
        let dir = app.path().app_config_dir().map_err(|err| err.to_string())?;
        subscription_sources::save(&dir, &data)
    })
    .await
}

#[tauri::command]
async fn save_profile(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    config: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let dir = app.path().app_config_dir().map_err(|err| err.to_string())?;
        let mut core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        engine::save_profile(&mut core, &dir, &config)
    })
    .await
}

/// Mirrors the live selection to the on-disk profile while connected; see the engine.
#[tauri::command]
async fn mirror_profile(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    config: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let dir = app.path().app_config_dir().map_err(|err| err.to_string())?;
        let mut core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        engine::mirror_profile(&mut core, &dir, &config)
    })
    .await
}

#[tauri::command]
async fn clear_profile(state: State<'_, Arc<Mutex<Core>>>) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let mut core = state.lock().map_err(|err| err.to_string())?;
        engine::clear_profile(&mut core)
    })
    .await
}

#[tauri::command]
async fn connect(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    mode: String,
) -> Result<Snapshot, String> {
    let state = state.inner().clone();
    blocking(move || {
        let mut core = state.lock().map_err(|error| error.to_string())?;
        engine::connect(&mut core, &WebEvents(app), mode)
    })
    .await
}

#[tauri::command]
async fn set_connection_mode(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    mode: String,
    config: Option<String>,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let mut core = state.lock().map_err(|err| err.to_string())?;
        engine::set_connection_mode(&mut core, &WebEvents(app), mode, config)
    })
    .await
}

#[tauri::command]
async fn disconnect(
    state: State<'_, Arc<Mutex<Core>>>,
    interrupt: State<'_, ConnectInterrupt>,
) -> Result<Snapshot, String> {
    // Before waiting for the Core lock: an in-flight connect (or auto-reconnect attempt) holds
    // it through long waits, and this is what cuts those short so the disconnect can proceed.
    interrupt.0.store(true, Ordering::SeqCst);
    let state = state.inner().clone();
    blocking(move || {
        let mut core = state.lock().map_err(|error| error.to_string())?;
        engine::disconnect(&mut core)
    })
    .await
}

/// Open an external link (About page: project repository, chat group) in the user's
/// default browser. Only web and Telegram links are allowed, so a build-time
/// misconfiguration cannot turn this into an arbitrary launcher.
#[tauri::command]
async fn open_external(url: String) -> Result<(), String> {
    blocking(move || external_url::open(&url)).await
}

/// The directory that holds this app's config and local logs (crash logs, and the runtime log
/// the privileged service keeps). Shown in Settings so a user can find the logs for a bug report.
#[tauri::command]
fn log_directory(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Open that directory in the system file manager.
#[tauri::command]
async fn open_log_directory(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        use tauri_plugin_opener::OpenerExt;
        let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        app.opener()
            .open_path(dir.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Only a watchdog relaunch can request a one-shot connection restoration.
#[tauri::command]
async fn take_crash_recovery(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
) -> Result<bool, String> {
    let core = state.inner().clone();
    blocking(move || app.state::<watchdog::Guard>().recovery_due(&core)).await
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The in-flight connect's cancel flag, reachable without the Core lock. `disconnect` sets it
/// first thing; the waits inside `spawn_core` poll it and abort within one poll interval, so
/// the lock is released and the disconnect proceeds instead of waiting out a 30 s timeout.
pub(crate) struct ConnectInterrupt(Arc<AtomicBool>);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let core = Arc::new(Mutex::new(Core::new()));
    let interrupt = ConnectInterrupt(core.lock().expect("fresh core lock").interrupt.clone());
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .targets([
                    #[cfg(debug_assertions)]
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                // The plugin's default level is Trace, which writes every mDNS and mio event to
                // disk - on Windows that shows up as constant disk I/O and noticeable power drain
                // and stutter. Debug builds keep Debug, release builds come down to Info, and the
                // per-packet floods from mdns_sd and mio are pushed to Warn on their own.
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .level_for("mdns_sd", log::LevelFilter::Warn)
                .level_for("mio", log::LevelFilter::Warn)
                .build(),
        )
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // Position only: the size follows the screen shown (login card or main UI) and is set by the webview.
                .with_state_flags(tauri_plugin_window_state::StateFlags::POSITION)
                .build(),
        )
        .manage(core.clone())
        .manage(interrupt)
        .manage(Arc::new(port_reclaim::Reclaimer::default()))
        .invoke_handler(tauri::generate_handler![
            custom_rules::import_custom_rules,
            app_update::check_app_update,
            notifications::send_desktop_notification,
            tun_service::tun_service_status,
            tun_service::install_tun_service,
            tun_service::uninstall_tun_service,
            network_info::get_exit_info,
            lan::get_lan_addresses,
            network_info::network_check,
            dns_repair::flush_dns_cache,
            unlock::unlock_check,
            unlock::probe_unlock,
            quality_report::save_quality_report,
            unlock::unlock_cancel,
            network_info::get_auto_selection,
            network_info::select_node,
            shortcuts::set_shortcut_recording,
            shortcuts::load_shortcuts,
            shortcuts::save_shortcuts,
            connections::list_connections,
            connections::connection_traffic,
            connections::set_connection_watch,
            connections::application_icon,
            connections::close_connections,
            app_policies::set_application_policy,
            sync_tray,
            load_network_settings,
            settings_store::get_client_setting,
            settings_store::set_client_setting,
            proxy_diagnostics,
            port_reclaim::inspect_proxy_port,
            port_reclaim::release_proxy_port,
            save_network_settings,
            connection_state,
            take_crash_recovery,
            read_logs,
            probe_node,
            begin_probe,
            probe_delay,
            probe_speed,
            probe_speed_up,
            end_probe,
            fetch_subscription,
            fetch_subscription_details,
            fetch_provider,
            convert_subscription,
            validate_subscription,
            load_subscriptions,
            save_subscriptions,
            save_profile,
            mirror_profile,
            clear_profile,
            set_connection_mode,
            connect,
            disconnect,
            open_external,
            lan_transfer::lan_get_local_device,
            lan_transfer::lan_add_manual_device,
            lan_transfer::lan_get_settings,
            lan_transfer::lan_update_settings,
            lan_transfer::lan_refresh_devices,
            lan_transfer::lan_scan_subnet,
            lan_transfer::lan_list_transfers,
            lan_transfer::lan_send_files,
            lan_transfer::lan_send_text,
            lan_transfer::lan_respond_incoming,
            lan_transfer::lan_pause_transfer,
            lan_transfer::lan_resume_transfer,
            lan_transfer::lan_cancel_transfer,
            lan_transfer::lan_get_history,
            lan_transfer::lan_clear_history,
            lan_transfer::lan_list_trusted,
            lan_transfer::lan_unpair,
            lan_transfer::lan_pair,
            lan_transfer::lan_respond_pair,
            lan_transfer::lan_sync_pull,
            lan_transfer::lan_respond_sync,
            lan_transfer::lan_get_conversation,
            log_directory,
            open_log_directory,
            lan_transfer::lan_open_path,
            lan_transfer::lan_reveal_path,
            lan_transfer::lan_delete_file,
            lan_transfer::lan_copy_file_to_clipboard,
            lan_transfer::lan_clipboard_files,
            lan_transfer::lan_start,
            lan_transfer::lan_stop,
            lan_transfer::lan_pick_files,
            lan_transfer::lan_pick_save_directory
        ])
        .setup(move |app| {
            app.manage(Arc::new(settings_store::SettingsStore::open(
                app.path().app_data_dir()?.join("airport-settings.json"),
            )));
            {
                // The LAN transfer service's state. Its lifetime is independent of the proxy
                // connection (section 6 of docs/desktop/局域网文件传输设计.md).
                let lan_dir = app.path().app_data_dir()?.join("lan");
                fs::create_dir_all(&lan_dir)?;
                let save_dir = app
                    .path()
                    .download_dir()
                    .unwrap_or_else(|_| lan_dir.clone());
                app.manage(Arc::new(nova_core::lan::Lan::new(
                    &tauri_plugin_os::hostname(),
                    lan_dir,
                    save_dir,
                    nova_core::lan::DEFAULT_PORT,
                )));
                // Brought up to stay: the receiver and multicast discovery run from the app's
                // start and do not wait for the LAN page to be opened.
                lan_transfer::autostart(app.handle());
            }
            // Keep the main window hidden at its real size. The webview shows it
            // once, after it knows whether this launch is the login card or the main window.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
                let _ = window.set_resizable(true);
                let _ = window.set_min_size(Some(tauri::LogicalSize::new(820.0, 650.0)));
                let _ = window.set_size(tauri::LogicalSize::new(960.0, 670.0));
            }
            {
                let dir = app.path().app_config_dir()?;
                fs::create_dir_all(&dir)?;
                let mut guard = core.lock().expect("connection state lock");
                guard.push_log("log.logRetention");
                // This program is its own supervisor.
                let itself = std::env::current_exe().map_err(|e| e.to_string());
                let watchdog = watchdog::Guard::start(&dir, itself).unwrap_or_else(|error| {
                    guard.push_log(msg("recovery.supervisorFailed", &[("error", text(error))]));
                    watchdog::Guard::disabled()
                });
                app.manage(watchdog);
                engine::initialize(&mut guard, &dir);
            }
            engine::watch_child(Arc::new(WebEvents(app.handle().clone())), core.clone());
            tray::setup(app)?;
            shortcuts::setup(app.handle())?;
            tray_speed::start(app.handle().clone(), core.clone());
            connections::start(app.handle().clone(), core.clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                WindowEvent::Focused(false) | WindowEvent::CloseRequested { .. }
            ) {
                shortcuts::end_recording(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("desktop client failed to start")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                // The macOS native menu and Cmd+Q may skip ExitRequested and deliver Exit
                // straight away. Both exit paths notify the daemon first and clean the network up
                // afterwards; stop() may be called more than once.
                if let Err(error) = app.state::<watchdog::Guard>().stop() {
                    log::error!("Could not mark normal client exit: {error}");
                }
                engine::shutdown(
                    &app.state::<Arc<Mutex<Core>>>(),
                    &app.state::<ConnectInterrupt>().0,
                );
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                show_main(app);
            }
        });
}
