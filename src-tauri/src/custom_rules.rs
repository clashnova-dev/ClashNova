//! Rule sets the user imported themselves: the original file is cached privately, and it only
//! goes back to the frontend to be submitted once the core has validated it.
use crate::{Core, Phase};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
const LIMIT: usize = 8 * 1024 * 1024;

pub(crate) fn http_url(raw: &str, https: bool) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "customRules.invalidUrl")?;
    if !(url.scheme() == "https" || (!https && url.scheme() == "http"))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("customRules.invalidUrl".into());
    }
    Ok(url)
}

pub(crate) fn proxy_address(core: &Core, via_proxy: bool) -> Result<Option<String>, String> {
    if !via_proxy {
        return Ok(None);
    }
    if core.phase != Phase::Connected {
        return Err("customRules.proxyRequired".into());
    }
    Ok(Some(format!(
        "http://127.0.0.1:{}",
        core.network.proxy_port
    )))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedRules {
    source: String,
    size: usize,
    digest: String,
    #[serde(flatten)]
    data: Value,
}

fn decode(binary: &std::path::Path, bytes: &[u8]) -> Result<Value, String> {
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Err("customRules.tooLarge".into());
    }
    let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    let mut command = std::process::Command::new(binary);
    crate::hide_console(&mut command)
        .arg("import-rule-set")
        .arg("-c")
        .arg(file.path());
    let output = crate::conversion::output(&mut command, Duration::from_secs(15), 1536 * 1024)
        .map_err(|_| "customRules.invalidFile")?;
    let source: Value = serde_json::from_slice(&output).map_err(|_| "customRules.invalidFile")?;
    let rules = source.get("rules").cloned().unwrap_or_else(|| json!([]));
    let config = json!({"outbounds":[{"type":"direct","tag":"direct"}], "route": {
        "rule_set":[{"type":"inline","tag":"import-check","rules":rules}],
        "rules":[{"rule_set":["import-check"],"outbound":"direct"}],"final":"direct"
    }});
    crate::subscription_validation::validate(binary, &config.to_string())
        .map_err(|_| "customRules.invalidFile")?;
    Ok(rules)
}

// Binary content is decoded in a restricted child process. Clash text goes to the same frontend
// converter the subscriptions use, and the full inline config that comes out still has to pass
// validate_subscription before it can be saved or applied.
fn read_source(binary: &std::path::Path, bytes: &[u8]) -> Result<Value, String> {
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Err("customRules.tooLarge".into());
    }
    if bytes.starts_with(b"SRS") {
        return decode(binary, bytes).map(|rules| json!({"rules": rules}));
    }
    if bytes.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        if bytes.len() > 2 * 1024 * 1024 {
            return Err("customRules.tooLarge".into());
        }
        let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        let mut command = std::process::Command::new(binary);
        crate::hide_console(&mut command)
            .arg("decode-mrs")
            .arg("-c")
            .arg(file.path());
        let output = crate::conversion::output(&mut command, Duration::from_secs(15), 1536 * 1024)
            .map_err(|_| "customRules.invalidFile")?;
        return Ok(
            json!({"text": String::from_utf8(output).map_err(|_| "customRules.invalidFile")?}),
        );
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "customRules.invalidFile")?
        .trim_start_matches('\u{feff}')
        .trim();
    if text.len() > 1536 * 1024 {
        return Err("customRules.tooLarge".into());
    }
    let payload = serde_json::from_str::<Value>(text)
        .ok()
        .is_some_and(|v| v.get("payload").is_some());
    if !payload && (text.starts_with('{') || text.starts_with("//") || text.starts_with("/*")) {
        // Something starting with a comment may still be a plain-text rule, so only JSON that
        // decoded successfully comes back as a native rule.
        if text.starts_with('{') {
            return decode(binary, text.as_bytes()).map(|rules| json!({"rules": rules}));
        }
        if let Ok(rules) = decode(binary, text.as_bytes()) {
            return Ok(json!({"rules": rules}));
        }
    }
    Ok(json!({"text": text}))
}

#[tauri::command]
pub async fn import_custom_rules(
    app: AppHandle,
    state: State<'_, Arc<Mutex<Core>>>,
    url: Option<String>,
    via_proxy: bool,
) -> Result<Option<ImportedRules>, String> {
    let proxy = {
        let core = state.try_lock().map_err(|_| "native.connectionBusy")?;
        proxy_address(&core, via_proxy && url.is_some())?
    };
    let local = if url.is_none() {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .add_filter(
                "Rule sets",
                &["srs", "json", "jsonc", "yaml", "yml", "txt", "list", "mrs"],
            )
            .pick_file(move |path| {
                let _ = tx.send(path);
            });
        let Some(path) = rx.await.map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        Some(path.into_path().map_err(|e| e.to_string())?)
    } else {
        None
    };
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("custom-rule-sources");
    crate::blocking(move || {
        let (source, bytes) = if let Some(raw) = url {
            let url = http_url(&raw, false)?;
            let mut builder = reqwest::blocking::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::limited(5));
            if let Some(proxy) = proxy {
                builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| e.to_string())?);
            }
            let mut response = builder
                .build()
                .map_err(|e| e.to_string())?
                .get(url)
                .send()
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?;
            let mut bytes = Vec::new();
            response
                .by_ref()
                .take(LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            (raw, bytes)
        } else {
            let path = local.ok_or("customRules.invalidFile")?;
            let mut bytes = Vec::new();
            std::fs::File::open(&path)
                .map_err(|e| e.to_string())?
                .take(LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            (
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                bytes,
            )
        };
        let data = read_source(&crate::resolve_binary()?, &bytes)?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        crate::storage::write_private(&dir.join(&digest), &bytes)?;
        Ok(Some(ImportedRules {
            source,
            size: bytes.len(),
            digest,
            data,
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Release tests run from `target/`, not beside the prepared sidecar.
    fn bundled_core() -> std::path::PathBuf {
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        let binary = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!("airport-core-{}{suffix}", env!("AIRPORT_TARGET")));
        assert!(
            binary.is_file(),
            "prepare the airport-core sidecar before custom rule tests"
        );
        binary
    }

    #[test]
    fn urls_reject_credentials_files_and_insecure_update_endpoints() {
        assert!(http_url("https://example.com/rules.json", true).is_ok());
        for url in [
            "file:///etc/passwd",
            "https://u:p@example.com/x",
            "https://example.com/#x",
            "http://example.com/x",
        ] {
            assert!(http_url(url, true).is_err());
        }
        assert!(http_url("http://localhost/rules.json", false).is_ok());
    }
    #[test]
    fn source_detection_keeps_clash_payloads_and_normalizes_bom() {
        let binary = bundled_core();
        for raw in [
            "payload: [example.test]",
            "{\"payload\":[\"+.example.test\"]}",
            "# rules\r\n192.0.2.0/24",
        ] {
            assert_eq!(read_source(&binary, raw.as_bytes()).unwrap()["text"], raw);
        }
        assert!(read_source(
            &binary,
            "\u{feff}{\"version\":3,\"rules\":[{\"domain\":[\"example.test\"]}]}".as_bytes()
        )
        .unwrap()["rules"]
            .is_array());
        assert!(read_source(&binary, &[0xff, 0xfe, 0]).is_err());
        assert!(read_source(&binary, &[0x28, 0xb5, 0x2f, 0xfd, 0]).is_err());
        assert!(read_source(&binary, br#"{"version":3,"rules":[{"bad":true}]}"#).is_err());
    }
    #[test]
    fn mrs_source_decodes_both_ip_families() {
        let binary = bundled_core();
        let result = read_source(
            &binary,
            include_bytes!("../../testdata/custom-rule-ipv4-ipv6.mrs"),
        )
        .unwrap();
        let source: Value = serde_json::from_str(result["text"].as_str().unwrap()).unwrap();
        assert_eq!(source["behavior"], "ipcidr");
        assert_eq!(source["payload"], json!(["192.0.2.0/24", "2001:db8::/112"]));
    }
    #[test]
    fn rules_validated_by_bundled_core() {
        let binary = bundled_core();
        assert!(decode(
            &binary,
            br#"{"version":3,"rules":[{"domain_suffix":["example.com"]}]}"#
        )
        .is_ok());
        assert!(decode(&binary, b"invalid").is_err());
        assert!(decode(
            &binary,
            br#"{"version":3,"rules":[{"domain_regex":["["]}]}"#
        )
        .is_err());
    }
}
