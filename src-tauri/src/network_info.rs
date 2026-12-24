//! Commands for how the network looks from here; the probes are in nova-core.
use crate::Core;
use nova_core::network_info::{self, AutoSelection, ExitInfo, NetworkCheck};
use std::sync::{Arc, Mutex};
use tauri::State;

#[tauri::command]
pub async fn get_exit_info(
    state: State<'_, Arc<Mutex<Core>>>,
    via_proxy: Option<bool>,
) -> Result<ExitInfo, String> {
    network_info::get_exit_info(state.inner(), via_proxy).await
}

#[tauri::command]
pub async fn get_auto_selection(
    state: State<'_, Arc<Mutex<Core>>>,
) -> Result<Option<AutoSelection>, String> {
    network_info::get_auto_selection(state.inner()).await
}

#[tauri::command]
pub async fn select_node(
    state: State<'_, Arc<Mutex<Core>>>,
    tag: String,
    selector: Option<String>,
) -> Result<(), String> {
    network_info::select_node(state.inner(), tag, selector).await
}

#[tauri::command]
pub async fn network_check(state: State<'_, Arc<Mutex<Core>>>) -> Result<NetworkCheck, String> {
    network_info::network_check(state.inner()).await
}
