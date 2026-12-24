//! Switching mode while online: the old connection is stopped only once the new one is ready,
//! and the firewall covers the whole handover and the rollback with it.
use crate::connection::{ConnEvent, Phase};
use crate::engine::*;
use crate::{storage, traffic, tun, tun_service};
use std::{fs, time::Instant};

pub fn finish(core: &mut Core) -> Result<(), String> {
    if !core.switch_guard {
        return Ok(());
    }
    // The system proxy is restored only once the TUN is confirmed usable; spawn_core has already
    // set the new one up.
    if core.mode == "tun" {
        restore_active_proxy(core)?;
    }
    let armed = core.mode == "tun" && core.network.tun.kill_switch;
    match core.child.as_ref() {
        Some(CoreProcess::Service(service)) => service.finish_switch(armed)?,
        _ => return Err("native.tunCoreStopped".into()),
    }
    core.switch_guard = false;
    core.tun_guard = armed;
    core.guard_confirmed = armed;
    Ok(())
}

pub fn switch(
    core: &mut Core,
    events: Option<&dyn Events>,
    target: &str,
    config: Option<&str>,
) -> Result<(), String> {
    let path = core
        .config_path
        .clone()
        .ok_or("native.importSubscriptionFirst")?;
    let original = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    // Switching node hot only updates the running selector. The frontend passes the current
    // config in, so a mode switch does not land back on the old node.
    let profile = config.unwrap_or(&original);
    let mut candidate: serde_json::Value =
        serde_json::from_str(&core.network.apply_to_config(profile)?).map_err(|e| e.to_string())?;
    tun::configure(&mut candidate, target == "tun", &core.network.tun)?;
    // Check the privileged service's allowlist up front: a config error must not break an old
    // connection that still works.
    traffic::Endpoint::new()?.configure(&mut candidate);
    airport_tun_service::safe_config(candidate)?;
    tun_service::protect_switch(
        core.tun_credentials
            .as_deref()
            .ok_or("native.tunServiceNotInitialized")?,
    )?;
    core.switch_guard = true;
    core.guard_confirmed = true;
    // The service process has an identity the firewall recognises, which is what lets system
    // proxy mode finish its connectivity check while the protection is up.
    core.service_core = true;
    core.auto_reconnect = false;
    core.recovery.reset();
    core.apply(ConnEvent::CoreExited)?;
    core.message = "status.connecting".into();
    if let Some(events) = events {
        emit_state(events, core);
    }
    let previous = core.mode.clone();
    let result = (|| {
        stop_child(core)?;
        core.traffic_endpoint = None;
        storage::write_private(&path, profile.as_bytes())?;
        core.mode = target.to_owned();
        spawn_core(core, events)?;
        finish(core)
    })();
    if let Err(error) = result {
        if core.phase == Phase::Connected {
            // The new proxy is usable and only the commit's reply failed, which leaves the state
            // uncertain: keep it, and do not tear down a path that is already in effect.
            core.auto_reconnect = true;
            core.record_recovery_intent(true);
            core.message = error.clone();
            guard_notice(core);
            return Err(core.message.clone());
        }
        // The rollback is inside the same protected region, so stop_core - which would release
        // the firewall - must never be called here.
        let rollback = (|| {
            stop_child(core)?;
            restore_active_proxy(core)?;
            storage::write_private(&path, profile.as_bytes())?;
            core.mode = previous.clone();
            core.phase = Phase::Reconnecting;
            spawn_core(core, events)?;
            finish(core)
        })();
        core.mode = previous;
        if let Err(rollback_error) = rollback {
            if core.phase == Phase::Connected {
                // When the rollback is ready but the reply that lifted the protection is
                // uncertain, a verified connection must not be torn down either.
                core.auto_reconnect = true;
                core.record_recovery_intent(true);
                core.message = rollback_error;
                guard_notice(core);
                return Err(core.message.clone());
            }
            // With both modes failing to start, stay blocked and wait for a retry or for the user
            // to disconnect explicitly.
            let _ = stop_child(core);
            core.traffic_endpoint = None;
            core.phase = Phase::Failed;
            core.message = format!("{error}; {rollback_error}");
            guard_notice(core);
            core.record_recovery_intent(false);
            return Err(core.message.clone());
        }
        core.auto_reconnect = true;
        core.record_recovery_intent(true);
        return Err(error);
    }
    core.auto_reconnect = true;
    core.recovery.healthy(Instant::now());
    core.record_recovery_intent(true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    // A live reload within the same mode - rule/global, the proxy chain, the rule-set switches -
    // goes through the same transaction: a failed pre-check leaves the old connection and the old
    // config untouched, instead of disconnecting first and exposing the user to a direct
    // connection the way the old implementation did.
    #[test]
    fn same_mode_reload_preflight_failure_keeps_the_connection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let original = r#"{"inbounds":[{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":2080}],"outbounds":[{"type":"direct","tag":"direct"}],"route":{"final":"direct"}}"#;
        let updated = r#"{"inbounds":[{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":2080}],"outbounds":[{"type":"direct","tag":"direct"}],"route":{"final":"direct","rules":[]}}"#;
        storage::write_private(&path, original.as_bytes()).unwrap();
        let mut core = Core::new();
        core.phase = Phase::Connected;
        core.config_path = Some(path.clone());
        assert_eq!(
            switch(&mut core, None, "system", Some(updated)),
            Err("native.tunServiceNotInitialized".into())
        );
        assert_eq!(core.phase, Phase::Connected);
        assert_eq!(core.mode, "system");
        assert!(!core.switch_guard && !core.service_core);
        assert_eq!(fs::read_to_string(path).unwrap(), original);
    }

    #[test]
    fn preflight_failure_keeps_the_old_connection_and_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let original = r#"{"inbounds":[{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":2080}],"outbounds":[{"type":"direct","tag":"direct"}],"route":{"final":"direct"}}"#;
        storage::write_private(&path, original.as_bytes()).unwrap();
        let mut core = Core::new();
        core.phase = Phase::Connected;
        core.config_path = Some(path.clone());
        core.traffic_endpoint = Some(traffic::Endpoint::new().unwrap());
        let endpoint = core.traffic_endpoint.clone();
        assert_eq!(
            switch(&mut core, None, "tun", None),
            Err("native.tunServiceNotInitialized".into())
        );
        assert_eq!(core.phase, Phase::Connected);
        assert_eq!(core.mode, "system");
        assert!(core.traffic_endpoint == endpoint);
        assert!(core.auto_reconnect && !core.switch_guard && !core.service_core);
        assert_eq!(fs::read_to_string(path).unwrap(), original);
    }
}
