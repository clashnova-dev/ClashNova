//! In-app updates. NSH's updater library judges the manifest and its signature and replaces the
//! app; the download is the core's, so it goes through the proxy or a mirror as the original's does.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use nova_core::{app_update, custom_rules, probe};
use nsh_core::prelude::*;
use nsh_updater::{install::Installation, Available, Config};
use tokio::sync::mpsc;

use crate::host::{host, json};
use crate::{asset_dirs, off_thread};

/// The most a manifest or its signature may take.
const MANIFEST_LIMIT: usize = 1 << 20;

/// What the last check offered, and its archive once that is down.
#[derive(Clone)]
struct Offer {
    config: Vec<u8>,
    id: String,
    available: Available,
    proxy: Option<String>,
    archive: Option<PathBuf>,
}

static OFFER: Mutex<Option<Offer>> = Mutex::new(None);

fn offer() -> MutexGuard<'static, Option<Offer>> {
    OFFER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `nsh package` puts `nsh.json`'s `updater` beside the assets. A build without one, a
/// development run among them, has no source of updates.
fn packaged_config() -> Option<Vec<u8>> {
    asset_dirs()
        .iter()
        .find_map(|assets| std::fs::read(assets.join(nsh_updater::CONFIG_ASSET)).ok())
}

/// The packaged source, or the manifest at `endpoint` when the user names one. Either way the
/// manifest has to be signed with the package's key.
fn source(config: &[u8], endpoint: &str) -> Result<Config, String> {
    let config = Config::parse(config).map_err(|e| e.to_string())?;
    let config = match endpoint.trim() {
        "" => config,
        url => config.app_feed(url).map_err(|e| e.to_string())?,
    };
    if config.manifest_url().is_empty() {
        return Err("nsh.updatesNoSource".into());
    }
    Ok(config)
}

/// The newer version the source offers, its archive taken from the mirror when one is set.
fn find(
    config: &Config,
    download_base: &str,
    proxy: Option<&str>,
) -> Result<Option<Available>, String> {
    let manifest = app_update::fetch(&config.manifest_url(), proxy, MANIFEST_LIMIT)?;
    let signature = match config.signature_url() {
        Some(url) => Some(app_update::fetch(&url, proxy, MANIFEST_LIMIT)?),
        None => None,
    };
    let found = config
        .check(&manifest, signature.as_deref(), &nsh_updater::platform())
        .map_err(|e| e.to_string())?;
    let Some(mut available) = found else {
        return Ok(None);
    };
    if !download_base.trim().is_empty() {
        available.url = app_update::mirrored(download_base.trim(), &available.url)?;
    }
    Ok(Some(available))
}

/// Downloads the archive into `dir`, which holds nothing else, and checks it against the size and
/// hash the manifest gives.
fn save(
    available: &Available,
    dir: &Path,
    proxy: Option<&str>,
    mut report: impl FnMut(u64),
) -> Result<PathBuf, String> {
    // Without a hash the address is a page to get the app from, not an archive of it.
    let sha256 = available.sha256.as_deref().ok_or("nsh.updatesManual")?;
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // Only the two kinds of archive `nsh package` makes; the address does not name the file.
    let zip = available.url.split(['?', '#']).next().unwrap_or_default();
    let path = dir.join(if zip.ends_with(".zip") {
        "update.zip"
    } else {
        "update.tar.gz"
    });
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut checked = nsh_updater::Download::new(sha256, available.size);
    app_update::download(&available.url, proxy, Duration::from_secs(600), |chunk| {
        let received = checked.update(chunk).map_err(|e| e.to_string())?;
        file.write_all(chunk).map_err(|e| e.to_string())?;
        report(received);
        Ok(())
    })?;
    checked.finish().map_err(|e| e.to_string())?;
    Ok(path)
}

/// Bytes of the update received so far.
#[derive(Debug, Clone, JsObject)]
pub struct UpdateProgress {
    pub received: f64,
    /// All of them, when the manifest says.
    pub total: Option<f64>,
}

/// Looking for, downloading and installing a newer version.
#[module]
pub struct Updates;

#[module]
impl Updates {
    /// The JSON of a newer version's `{version, notes}`, or `null`. `endpoint` and
    /// `download_base` may be empty; `via_proxy` needs a connection.
    pub async fn check(
        endpoint: String,
        download_base: String,
        via_proxy: bool,
    ) -> Result<String, String> {
        let host = host().await?;
        off_thread(move || {
            let bytes = packaged_config().ok_or("nsh.updatesNoSource")?;
            let config = source(&bytes, &endpoint)?;
            let proxy = custom_rules::proxy_address(&*host.idle_core()?, via_proxy)?;
            // A check that fails keeps what an earlier one offered.
            let Some(available) = find(&config, &download_base, proxy.as_deref())? else {
                *offer() = None;
                return json(&None::<()>);
            };
            let shown = serde_json::json!({
                "version": available.version,
                "notes": available.notes.clone().unwrap_or_default(),
            });
            *offer() = Some(Offer {
                config: bytes,
                id: config.id,
                available,
                proxy,
                archive: None,
            });
            json(&shown)
        })
        .await
    }

    /// Downloads what `check` offered, reporting the bytes as they arrive.
    pub async fn download(
        #[args(progress)] on_progress: Callback<UpdateProgress>,
    ) -> Result<(), String> {
        let host = host().await?;
        let (send, mut receive) = mpsc::unbounded_channel();
        let _forward = spawn(async move {
            while let Some(progress) = receive.recv().await {
                on_progress.post(progress);
            }
        });
        off_thread(move || {
            let wanted = offer().clone().ok_or("error.updateInstallFailed")?;
            let size = wanted.available.size;
            let mut told = 0;
            let archive = save(
                &wanted.available,
                &host.dir.join("updates"),
                wanted.proxy.as_deref(),
                |received| {
                    // Often enough for a smooth bar, without a message for every chunk.
                    if received - told >= 256 * 1024 || Some(received) == size {
                        told = received;
                        let _ = send.send(UpdateProgress {
                            received: received as f64,
                            total: size.map(|size| size as f64),
                        });
                    }
                },
            )?;
            // A check made meanwhile may have offered something else.
            if let Some(current) = offer()
                .as_mut()
                .filter(|current| current.available.sha256 == wanted.available.sha256)
            {
                current.archive = Some(archive);
            }
            Ok(())
        })
        .await
    }

    /// Puts the downloaded version in this app's place; it runs after a restart.
    pub async fn install() -> Result<(), String> {
        off_thread(|| {
            let ready = offer().clone().ok_or("error.updateInstallFailed")?;
            let archive = ready.archive.ok_or("error.updateInstallFailed")?;
            // A system package, or a run from a build folder, is not replaced in place.
            let installation = Installation::current(&ready.id, &ready.config)
                .filter(Installation::can_install)
                .ok_or("nsh.updatesManual")?;
            // Test cores are this process's children and would outlive it.
            probe::stop_all();
            // The restart starts the program from where it is now, before the swap moves it.
            nsh_core::restart::remember_program();
            installation.install(&archive).map_err(|e| e.to_string())?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// A config as `nsh package` writes it, taking updates from a GitHub repository. It names no
    /// key, so the manifests here go unsigned: the signature check is the updater library's own.
    const CONFIG: &[u8] =
        br#"{"id":"dev.airport.client.nsh","version":"1.0.0","github":"owner/repo"}"#;

    fn manifest(url: &str, sha256: &str, size: usize) -> Vec<u8> {
        serde_json::json!({
            "id": "dev.airport.client.nsh",
            "version": "1.1.0",
            "notes": "Fixes",
            "platforms": {
                (nsh_updater::platform()): { "url": url, "sha256": sha256, "size": size }
            },
        })
        .to_string()
        .into_bytes()
    }

    /// Answers one request with `body`.
    fn serve(body: Vec<u8>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 2048]);
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(&body).unwrap();
        });
        format!("http://{address}/ClashNova-1.1.0.tar.gz")
    }

    #[test]
    fn a_build_without_a_source_says_so_and_an_address_needs_the_package_to_allow_it() {
        // A package that leaves the address to the user (the key is RFC 8032's first test one).
        let runtime = br#"{"id":"a","version":"1.0.0","source":"runtime",
            "publicKey":"11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="}"#;
        assert_eq!(source(runtime, "").unwrap_err(), "nsh.updatesNoSource");
        let chosen = "https://example.com/releases/latest-nsh.json";
        assert_eq!(source(runtime, chosen).unwrap().manifest_url(), chosen);
        assert!(source(CONFIG, "")
            .unwrap()
            .manifest_url()
            .contains("owner/repo"));
        // Without `"source": "runtime"` the user's own address is refused.
        assert!(source(CONFIG, chosen).is_err());
        // The form the README gives for a release: a manifest of its own name. The signature keeps
        // its fixed name beside it.
        let release = br#"{"id":"a","version":"1.0.0","source":"runtime",
            "url":"https://example.com/latest-nsh.json",
            "publicKey":"11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="}"#;
        let release = source(release, "").unwrap();
        assert_eq!(
            release.manifest_url(),
            "https://example.com/latest-nsh.json"
        );
        assert_eq!(
            release.signature_url().unwrap(),
            "https://example.com/latest.json.sig"
        );
    }

    #[test]
    fn keeps_only_an_archive_that_matches_the_manifest() {
        let body = b"not really an archive".to_vec();
        let sha256 = nsh_updater::sha256(&body);
        let config = Config::parse(CONFIG).unwrap();
        let url = serve(body.clone());
        let available = config
            .check(
                &manifest(&url, &sha256, body.len()),
                None,
                &nsh_updater::platform(),
            )
            .unwrap()
            .unwrap();
        let dir = std::env::temp_dir().join(format!("clashnova-update-{}", std::process::id()));
        let mut last = 0;
        let path = save(&available, &dir, None, |received| last = received).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), body);
        assert_eq!(path.file_name().unwrap(), "update.tar.gz");
        assert_eq!(last, body.len() as u64);

        let mut wrong = available.clone();
        wrong.url = serve(body.clone());
        wrong.sha256 = Some("0".repeat(64));
        assert!(save(&wrong, &dir, None, |_| {}).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
