//! 在保存订阅之前使用同一打包内核校验，不监听端口、不触碰当前代理会话。
use std::{io::Write, path::Path, process::Command, time::Duration};

pub fn validate(binary: &Path, raw: &str) -> Result<(), String> {
    if raw.len() > 2 * 1024 * 1024 {
        return Err("error.subscriptionTooLarge".into());
    }
    let mut config: serde_json::Value = serde_json::from_str(raw).map_err(|_| "native.configInvalid")?;
    let object = config.as_object_mut().ok_or("native.configNotObject")?;
    // 与运行配置一致：订阅不能决定客户端监听器、日志文件及控制 API。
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
        .map_err(|_| "native.configInvalid".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_core_rejects_invalid_subscription_before_persistence() {
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        let binary = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries")
            .join(format!("airport-core-{}{suffix}", env!("AIRPORT_TARGET")));
        assert!(binary.is_file(), "prepare:sidecars must run before native validation tests");
        let valid = r#"{"outbounds":[{"type":"socks","tag":"A","server":"127.0.0.1","server_port":1080}],"route":{"final":"A"}}"#;
        assert!(validate(&binary, valid).is_ok());
        assert!(validate(&binary, &valid.replace("socks", "nonexistent-protocol")).is_err());
        assert!(validate(&binary, &valid.replace("1080", "70000")).is_err());
        assert!(validate(&binary, "not JSON").is_err());
    }
}
