//! Commands for the installed network service; its client is in nova-core.
use crate::Core;
use nova_core::tun_service::{self, ServiceStatus};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State};

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("tun-service.json"))
}

#[tauri::command]
pub async fn tun_service_status(app: AppHandle) -> Result<ServiceStatus, String> {
    let path = path(&app)?;
    crate::blocking(move || Ok(tun_service::status(&path))).await
}

#[tauri::command]
pub async fn install_tun_service(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
) -> Result<ServiceStatus, String> {
    let path = path(&app)?;
    let state = state.inner().clone();
    crate::blocking(move || tun_service::install(&path, &state)).await
}

#[tauri::command]
pub async fn uninstall_tun_service(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
) -> Result<ServiceStatus, String> {
    let path = path(&app)?;
    let state = state.inner().clone();
    crate::blocking(move || tun_service::uninstall(&path, &state)).await
}
