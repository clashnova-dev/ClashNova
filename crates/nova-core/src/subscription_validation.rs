//! Validates with the same bundled core before a subscription is saved, listening on no port and
//! touching no part of the current proxy session.
use std::{io::Write, path::Path, process::Command, time::Duration};

pub fn validate(binary: &Path, raw: &str) -> Result<(), String> {
    if raw.len() > 2 * 1024 * 1024 {
        return Err("error.subscriptionTooLarge".into());
    }
    let mut config: serde_json::Value = serde_json::from_str(raw).map_err(|_| "native.configInvalid")?;
    let object = config.as_object_mut().ok_or("native.configNotObject")?;
    // The same rule as for the running config: a subscription does not get to decide the client's
    // listeners, its log file or its control API.
    object.remove("experimental");
    object.remove("services");
    object.insert("inbounds".into(), serde_json::json!([]));
    object.insert("log".into(), serde_json::json!({"disabled": true}));
    airport_tun_service::validate_profile_options(&config)?;
    let mut input = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    input.write_all(config.to_string().as_bytes()).map_err(|e| e.to_string())?;
    input.flush().map_err(|e| e.to_string())?;
    let mut command = Command::new(binary);
    crate::hide_console(&mut command).arg("check").arg("-c").arg(input.path());
    crate::conversion::output(&mut command, Duration::from_secs(15), 64 * 1024)
        .map(|_| ())
        .map_err(|error| match error.as_str() {
            "native.subscriptionConvertFailed" => "native.configInvalid".into(),
            _ => error,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_core_rejects_invalid_subscription_before_persistence() {
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        let binary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/binaries")
            .join(format!("airport-core-{}{suffix}", env!("AIRPORT_TARGET")));
        assert!(binary.is_file(), "prepare:sidecars must run before native validation tests");
        let valid = r#"{"outbounds":[{"type":"socks","tag":"A","server":"127.0.0.1","server_port":1080}],"route":{"final":"A"}}"#;
        assert!(validate(&binary, valid).is_ok());
        assert!(validate(&binary, &valid.replace("socks", "nonexistent-protocol")).is_err());
        assert!(validate(&binary, &valid.replace("1080", "70000")).is_err());
        assert!(validate(&binary, "not JSON").is_err());
    }
}
