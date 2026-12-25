//! LAN transfer: the commands and events of the Tauri shell's `lan_*`, over the same core.

use std::future::Future;
use std::sync::{Arc, OnceLock};

use nova_core::lan::{self, Lan, LanSettingsView, Place};
use nova_core::paths;
use nsh_core::prelude::*;
use tokio::sync::broadcast;

use crate::host::json;
use crate::{off_thread, DATA_ID};

/// While this shell runs beside the installed app it listens on a port of its own, as it does for
/// the proxy: both would otherwise ask for the LocalSend port. Discovery still finds it, since an
/// announcement carries the port.
const DEVELOPMENT_LAN_PORT: u16 = lan::DEFAULT_PORT + 1;

/// An event under its `lan://*` name, with its payload as JSON.
type Event = (&'static str, String);

fn events() -> &'static broadcast::Sender<Event> {
    static EVENTS: OnceLock<broadcast::Sender<Event>> = OnceLock::new();
    EVENTS.get_or_init(|| broadcast::channel(256).0)
}

static SERVICE: OnceLock<Arc<Lan>> = OnceLock::new();

/// The one LAN service of the app.
async fn service() -> Result<Arc<Lan>, String> {
    if let Some(service) = SERVICE.get() {
        return Ok(service.clone());
    }
    off_thread(|| {
        let data = paths::data_dir(DATA_ID)?.join("lan");
        let downloads = paths::download_dir(DATA_ID).unwrap_or_else(|| data.clone());
        let port = if DATA_ID == paths::APP_ID {
            lan::DEFAULT_PORT
        } else {
            DEVELOPMENT_LAN_PORT
        };
        let host = gethostname::gethostname().to_string_lossy().into_owned();
        Ok(SERVICE
            .get_or_init(|| Arc::new(Lan::new(&host, data, downloads, port)))
            .clone())
    })
    .await
}

/// Runs `work` on the runtime's threads, which the service needs for its sockets and tasks.
async fn run<T, F>(work: impl FnOnce(Arc<Lan>) -> F) -> Result<T, String>
where
    T: Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    let future = work(service().await?);
    background(future).await.map_err(|e| e.to_string())?
}

/// Runs a call that reads or writes the records off the UI thread.
async fn disk<T: Send + 'static>(
    work: impl FnOnce(&Lan) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let service = service().await?;
    off_thread(move || work(&service)).await
}

/// The transfer of files and text with devices on the local network.
#[module]
pub struct LanTransfer;

#[module]
impl LanTransfer {
    /// Calls `listener` with the JSON payload of each event of this name (`lan://…`).
    pub fn on(
        name: String,
        #[args(payload)] listener: Callback<String>,
        _cx: &mut ModuleCx,
    ) -> Stop {
        let mut receiver = events().subscribe();
        let task = spawn(async move {
            loop {
                match receiver.recv().await {
                    Ok((event, payload)) if event == name => listener.post(payload),
                    Ok(_) => continue,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
        Stop::new(move || task.cancel())
    }

    /// Starts the receiver and discovery; idempotent.
    pub async fn start() -> Result<(), String> {
        run(|lan| async move {
            lan.start(|name, payload| {
                let _ = events().send((name, payload.to_string()));
            })
            .await
        })
        .await
    }

    /// Stops the receiver and discovery.
    pub async fn stop() -> Result<(), String> {
        run(|lan| async move { lan.stop().await }).await
    }

    /// The JSON of this machine's `LanLocalDevice`.
    pub async fn local_device() -> Result<String, String> {
        disk(|lan| json(&lan.local_device()?)).await
    }

    /// The JSON of the `LanSettings`.
    pub async fn settings() -> Result<String, String> {
        disk(|lan| json(&lan.settings()?)).await
    }

    /// Stores the `LanSettings` and answers them as applied.
    pub async fn update_settings(settings: String) -> Result<String, String> {
        let settings: LanSettingsView =
            serde_json::from_str(&settings).map_err(|e| e.to_string())?;
        run(|lan| async move { json(&lan.update_settings(settings).await?) }).await
    }

    /// Persists the folder received files go to and answers it as stored.
    pub async fn set_save_directory(folder: String) -> Result<String, String> {
        disk(move |lan| lan.set_save_directory(folder.as_ref())).await
    }

    /// The JSON of the device found at `IP` or `IP:port`.
    pub async fn add_manual_device(addr: String) -> Result<String, String> {
        run(|lan| async move { json(&lan.add_manual_device(&addr).await?) }).await
    }

    /// Announces again, so the devices answer.
    pub async fn refresh_devices() -> Result<(), String> {
        run(|lan| async move { lan.refresh_devices().await }).await
    }

    /// Asks each address of the subnet, for networks that drop multicast.
    pub async fn scan_subnet() -> Result<(), String> {
        run(|lan| async move { lan.scan_subnet().await }).await
    }

    /// The JSON of the transfers under way.
    pub async fn transfers() -> Result<String, String> {
        disk(|lan| json(&lan.transfers()?)).await
    }

    /// Sends the files and answers the JSON of their task ids.
    pub async fn send_files(fingerprint: String, paths: Vec<String>) -> Result<String, String> {
        run(|lan| async move { json(&lan.send_files(&fingerprint, paths).await?) }).await
    }

    /// Sends a message and answers the JSON of its history entry.
    pub async fn send_text(fingerprint: String, text: String) -> Result<String, String> {
        run(|lan| async move { json(&lan.send_text(&fingerprint, text).await?) }).await
    }

    /// Accepts or refuses an offer, into `dir` where given.
    pub async fn respond_incoming(
        task: String,
        accept: bool,
        dir: Option<String>,
    ) -> Result<(), String> {
        run(|lan| async move { lan.respond_incoming(&task, accept, dir).await }).await
    }

    /// Asks a device to pair; resolves once it agrees.
    pub async fn pair(fingerprint: String) -> Result<(), String> {
        run(|lan| async move { lan.pair(&fingerprint).await }).await
    }

    /// Answers a pairing request.
    pub async fn respond_pair(request: String, accept: bool) -> Result<(), String> {
        run(|lan| async move { lan.respond_pair(&request, accept).await }).await
    }

    /// Asks a device for its subscriptions; resolves with its payload once it agrees.
    pub async fn sync_pull(fingerprint: String) -> Result<String, String> {
        run(|lan| async move { lan.sync_pull(&fingerprint).await }).await
    }

    /// Answers a request for this machine's subscriptions.
    pub async fn respond_sync(
        request: String,
        accept: bool,
        payload: String,
    ) -> Result<(), String> {
        run(|lan| async move { lan.respond_sync(&request, accept, payload).await }).await
    }

    /// The JSON of the history with one device.
    pub async fn conversation(fingerprint: String) -> Result<String, String> {
        disk(move |lan| json(&lan.conversation(&fingerprint)?)).await
    }

    /// The JSON of the whole history.
    pub async fn history() -> Result<String, String> {
        disk(|lan| json(&lan.history()?)).await
    }

    /// Forgets the history; files stay where they are.
    pub async fn clear_history() -> Result<(), String> {
        disk(|lan| lan.clear_history()).await
    }

    /// The JSON of the paired devices.
    pub async fn trusted() -> Result<String, String> {
        disk(|lan| json(&lan.trusted()?)).await
    }

    /// Forgets a paired device.
    pub async fn unpair(fingerprint: String) -> Result<(), String> {
        disk(move |lan| lan.unpair(&fingerprint)).await
    }

    /// Holds a transfer.
    pub async fn pause(task: String) -> Result<(), String> {
        run(|lan| async move { lan.pause(&task).await }).await
    }

    /// Continues a held transfer.
    pub async fn resume(task: String) -> Result<(), String> {
        run(|lan| async move { lan.resume(&task).await }).await
    }

    /// Ends a transfer.
    pub async fn cancel(task: String) -> Result<(), String> {
        run(|lan| async move { lan.cancel(&task).await }).await
    }

    /// Opens a recorded file in its default app.
    pub async fn open(path: String) -> Result<(), String> {
        let file = disk(move |lan| lan::file_to_open(&*lan.storage()?, &path)).await?;
        open_path(file).await
    }

    /// Shows a recorded file in the file manager, or its folder once the file is gone.
    pub async fn reveal(path: String) -> Result<(), String> {
        match disk(move |lan| lan::place_to_show(&*lan.storage()?, &path)).await? {
            Place::File(file) => reveal_path(file).await,
            Place::Folder(folder) => open_path(folder).await,
        }
    }

    /// Delete in the context menu.
    pub async fn delete(id: String) -> Result<(), String> {
        disk(move |lan| lan::delete_record(&*lan.storage()?, &id)).await
    }

    /// Puts a recorded file on the clipboard.
    pub async fn copy_file(path: String) -> Result<(), String> {
        disk(move |lan| lan::copy_file(&*lan.storage()?, &path)).await
    }
}
