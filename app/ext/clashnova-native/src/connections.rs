//! The connections the core reports, the programs behind them and the policy set for each.

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use nova_core::{app_icons, app_policies, connections};
use nsh_core::prelude::*;

use crate::host::{host, json};
use crate::off_thread;

/// The connection list and per-application policies.
#[module]
pub struct Connections;

#[module]
impl Connections {
    /// The JSON of the connection list `Snapshot`; it is read while `Connection.watch` says a
    /// page shows it.
    pub async fn list() -> Result<String, String> {
        let host = host().await?;
        off_thread(move || json(&connections::list(&host.monitor)?)).await
    }

    /// Closes connection `id`, or all of them; `session` must still be the one the list showed.
    pub async fn close(session: f64, id: Option<String>) -> Result<(), String> {
        let host = host().await?;
        background(async move {
            connections::close(&host.core, &host.monitor, session as u64, id).await
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// The icon of the program at a listed process path, as a data URL.
    pub async fn icon(app: String) -> Result<Option<String>, String> {
        let host = host().await?;
        off_thread(move || {
            let Some(path) = connections::program_path(&host.monitor, &app)? else {
                return Ok(None);
            };
            Ok(app_icons::load(&path)
                .map(|png| format!("data:image/png;base64,{}", BASE64.encode(png))))
        })
        .await
    }

    /// Sets the policy of one application (`inherit` drops it), in the saved profile and in the
    /// running core; the JSON of the resulting `PolicyResult`.
    pub async fn set_policy(app: String, policy: String) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let mut core = host.core()?;
            json(&app_policies::set_policy(
                &mut core,
                &host.settings,
                app,
                policy,
            )?)
        })
        .await
    }
}
