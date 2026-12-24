//! Latency probes, run through a test core of their own so the connection in use is left alone.

use nova_core::{probe, unlock};
use nsh_core::prelude::*;
use tokio::sync::mpsc;

use crate::host::{host, json};
use crate::off_thread;

/// The rate reached and the bytes moved so far.
#[derive(Debug, Clone, JsObject)]
pub struct SpeedProgress {
    pub mbps: f64,
    pub bytes: f64,
}

/// Runs `work` off the JS thread and hands the progress it reports to `listener`, which only that
/// thread may call.
async fn with_rates(
    listener: Callback<SpeedProgress>,
    work: impl FnOnce(mpsc::UnboundedSender<SpeedProgress>) -> Result<String, String> + Send + 'static,
) -> Result<String, String> {
    let (send, mut receive) = mpsc::unbounded_channel();
    let _forward = spawn(async move {
        while let Some(progress) = receive.recv().await {
            listener.post(progress);
        }
    });
    off_thread(move || work(send)).await
}

/// Latency tests of single nodes.
#[module]
pub struct Probe;

#[module]
impl Probe {
    /// Opens a test session over `config` with an isolated inbound per tag; answers its id.
    pub async fn begin(config: String, tags: Vec<String>) -> Result<String, String> {
        // The first call of a run also tells the core where its helper programs are.
        host().await?;
        off_thread(move || probe::begin(config, tags)).await
    }

    /// The JSON of a `ProbeDelay` for one tag of the session.
    pub async fn delay(session: String, tag: String) -> Result<String, String> {
        off_thread(move || json(&probe::delay(session, tag)?)).await
    }

    /// Times a download through `tag`, reporting the rate as it goes; answers the JSON of a
    /// `SpeedResult`.
    pub async fn speed(
        session: String,
        tag: String,
        #[args(progress)] on_progress: Callback<SpeedProgress>,
    ) -> Result<String, String> {
        with_rates(on_progress, move |rates| {
            json(&probe::speed(session, tag, move |mbps, bytes| {
                let _ = rates.send(SpeedProgress {
                    mbps,
                    bytes: bytes as f64,
                });
            })?)
        })
        .await
    }

    /// The same for an upload.
    pub async fn speed_up(
        session: String,
        tag: String,
        #[args(progress)] on_progress: Callback<SpeedProgress>,
    ) -> Result<String, String> {
        with_rates(on_progress, move |rates| {
            json(&probe::speed_up(session, tag, move |mbps, bytes| {
                let _ = rates.send(SpeedProgress {
                    mbps,
                    bytes: bytes as f64,
                });
            })?)
        })
        .await
    }

    /// The JSON of an `UnlockReport` for `services` as seen through `tag`.
    pub async fn unlock(
        session: String,
        tag: String,
        services: Vec<String>,
    ) -> Result<String, String> {
        background(async move { json(&unlock::probe_services(session, tag, services).await?) })
            .await
            .map_err(|e| e.to_string())?
    }

    /// Closes the session and its test core.
    pub async fn end(session: String) -> Result<(), String> {
        off_thread(move || {
            probe::end(&session);
            Ok(())
        })
        .await
    }
}
