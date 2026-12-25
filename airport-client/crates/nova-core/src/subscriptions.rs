//! Downloading, converting and loading subscriptions.

use crate::message::{msg, text};
use crate::{conversion, hide_console, provider_cache, sidecar, subscription_url};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

#[derive(Serialize)]
pub struct SubscriptionDownload {
    pub raw: String,
    pub userinfo: Option<String>,
}

/// Downloads the subscription at an address the user gave.
pub fn fetch(url: String) -> Result<SubscriptionDownload, String> {
    download(url, reqwest::header::HeaderMap::new(), false)
}

pub fn download(
    url: String,
    headers: reqwest::header::HeaderMap,
    provider: bool,
) -> Result<SubscriptionDownload, String> {
    let (bytes, userinfo) = download_bytes(url, headers, provider)?;
    let raw = String::from_utf8(bytes).map_err(|_| "native.subscriptionNotUtf8".to_string())?;
    Ok(SubscriptionDownload { raw, userinfo })
}

pub fn download_bytes(
    url: String,
    headers: reqwest::header::HeaderMap,
    provider: bool,
) -> Result<(Vec<u8>, Option<String>), String> {
    let parsed = if provider {
        subscription_url::validate_provider(&url)?
    } else {
        subscription_url::validate(&url)?
    };
    let origin = parsed.clone();
    let custom_headers = !headers.is_empty();
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let url = attempt.url();
            // These reasons are not keys: reqwest reports a refused redirect only as
            // "error following redirect", so they show up in debug output, never in the UI.
            if attempt.previous().len() >= 3 {
                attempt.error("too many subscription redirects")
            } else if (subscription_url::redirect_allowed(&origin, url)
                || (provider && origin.scheme() == "http" && origin.origin() == url.origin()))
                && (!custom_headers || origin.origin() == url.origin())
            {
                attempt.follow()
            } else {
                attempt.error("subscription redirected to an insecure address")
            }
        }))
        .build()
        .map_err(|err| err.to_string())?;
    // A generic provider link negotiates its format by UA, and the default asks for a full Clash
    // config so no policy or rule is lost. An explicit format argument is still passed through
    // untouched, and the one importer recognises sing-box and URI content alike.
    let user_agent = "clash.meta";
    let mut response = client
        .get(parsed)
        .header("User-Agent", user_agent)
        .headers(headers)
        .send()
        .map_err(|err| {
            msg(
                "native.subscriptionFetchFailed",
                &[("error", text(err.without_url()))],
            )
        })?;
    if response.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("native.subscriptionForbidden".into());
    }
    if !response.status().is_success() {
        return Err(msg(
            "native.subscriptionHttpStatus",
            &[("status", text(response.status()))],
        ));
    }
    let final_url = response.url();
    let final_local = final_url
        .host_str()
        .is_some_and(|host| host == "127.0.0.1" || host == "localhost");
    if final_url.scheme() != "https" && !(final_url.scheme() == "http" && (final_local || provider))
    {
        return Err("native.subscriptionRedirectInsecure".into());
    }
    let userinfo = response
        .headers()
        .get("subscription-userinfo")
        .or_else(|| {
            response
                .headers()
                .iter()
                .find(|(key, _)| key.as_str().ends_with("-subscription-userinfo"))
                .map(|(_, value)| value)
        })
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 4096)
        .map(str::to_owned);
    let mut bytes = Vec::new();
    response
        .by_ref()
        .take(2 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| err.to_string())?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("error.subscriptionTooLarge".into());
    }
    Ok((bytes, userinfo))
}

/// What a rule or proxy provider asks for.
pub struct ProviderRequest {
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub max_age: u64,
    pub force: bool,
    pub format: Option<String>,
    pub behavior: Option<String>,
    pub size_limit: Option<u64>,
}

/// A provider's text, from the cache in `dir` or downloaded; `mrs` rule sets are decoded by the
/// bundled core.
pub fn fetch_provider(
    dir: &Path,
    request: ProviderRequest,
    resource_dirs: &[PathBuf],
) -> Result<String, String> {
    let ProviderRequest {
        url,
        headers,
        max_age,
        force,
        format,
        behavior,
        size_limit,
    } = request;
    let bytes = provider_cache::fetch_bytes(dir, &url, &headers, max_age, force, |headers| {
        download_bytes(url.clone(), headers, true).map(|result| result.0)
    })?;
    if size_limit.is_some_and(|limit| limit > 0 && bytes.len() as u64 > limit) {
        return Err("error.subscriptionTooLarge".into());
    }
    if format.as_deref() != Some("mrs") {
        return String::from_utf8(bytes).map_err(|_| "native.subscriptionNotUtf8".into());
    }
    if !matches!(behavior.as_deref(), Some("domain" | "ipcidr")) {
        return Err("native.subscriptionConvertFailed".into());
    }
    // MRS is compressed binary, so the cache keeps the raw bytes; decoding happens in a child
    // process with a timeout and a cap on its output.
    let mut input = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    input.write_all(&bytes).map_err(|e| e.to_string())?;
    let mut command = Command::new(sidecar::resolve("airport-core", resource_dirs)?);
    hide_console(&mut command)
        .arg("decode-mrs")
        .arg("-c")
        .arg(input.path());
    let output = conversion::output(&mut command, Duration::from_secs(15), 16 * 1024 * 1024)?;
    let value: serde_json::Value =
        serde_json::from_slice(&output).map_err(|_| "native.converterOutputInvalid")?;
    if value["behavior"].as_str() != behavior.as_deref() {
        return Err("native.subscriptionConvertFailed".into());
    }
    String::from_utf8(output).map_err(|_| "native.converterOutputInvalid".into())
}

/// Turns share links into sing-box outbounds with the bundled converter.
pub fn convert(raw: &str, resource_dirs: &[PathBuf]) -> Result<String, String> {
    if raw.len() > 2 * 1024 * 1024 {
        return Err("error.subscriptionTooLarge".into());
    }
    let converter = sidecar::resolve("sing-box-sub", resource_dirs)?;
    let mut input = tempfile::NamedTempFile::new().map_err(|err| err.to_string())?;
    input
        .write_all(raw.as_bytes())
        .map_err(|err| err.to_string())?;
    input.flush().map_err(|err| err.to_string())?;
    let mut cmd = Command::new(converter);
    hide_console(&mut cmd)
        .arg(input.path())
        .arg("--only-nodes")
        .arg("--out")
        .arg("-");
    let output = conversion::output(&mut cmd, Duration::from_secs(15), 4 * 1024 * 1024)?;
    let nodes: Vec<serde_json::Value> =
        serde_json::from_slice(&output).map_err(|_| "native.converterOutputInvalid")?;
    if nodes.is_empty() {
        return Err("native.subscriptionNoNodes".into());
    }
    serde_json::to_string(&serde_json::json!({"outbounds": nodes})).map_err(|err| err.to_string())
}

/// The saved subscription list, `"null"` when there is none yet.
pub fn load_file(path: &Path) -> Result<String, String> {
    let metadata = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("null".into()),
        other => other.map_err(|error| error.to_string())?,
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("native.subscriptionListInvalid".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("native.subscriptionListInvalid".into());
    }
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "native.subscriptionListInvalid")?;
    if !value.is_array() {
        return Err("native.subscriptionListInvalid".into());
    }
    String::from_utf8(bytes).map_err(|_| "native.subscriptionListInvalid".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscription_files_distinguish_missing_empty_and_invalid_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("subscriptions.json");
        assert_eq!(load_file(&path).unwrap(), "null");
        fs::write(&path, b"[]").unwrap();
        assert_eq!(load_file(&path).unwrap(), "[]");
        for invalid in ["broken", "null", "{}"] {
            fs::write(&path, invalid).unwrap();
            assert!(load_file(&path).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
        }
        fs::write(&path, vec![b' '; 16 * 1024 * 1024 + 1]).unwrap();
        assert!(load_file(&path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn subscription_files_do_not_follow_symbolic_links() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.json");
        fs::write(&original, b"[]").unwrap();
        let link = dir.path().join("subscriptions.json");
        std::os::unix::fs::symlink(&original, &link).unwrap();
        assert!(load_file(&link).is_err());
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "requires the converter sidecar built by scripts/prepare-sidecars.py"]
    fn share_links_become_outbounds() {
        let uri = "trojan://example-password@127.0.0.1:443?sni=example.test#Node";
        let config: serde_json::Value = serde_json::from_str(&convert(uri, &[]).unwrap()).unwrap();
        assert_eq!(config["outbounds"][0]["tag"], "Node");
        assert_eq!(config["outbounds"][0]["type"], "trojan");
        assert_eq!(convert("not a subscription", &[]).is_err(), true);
    }
}
