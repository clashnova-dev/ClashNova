//! 在线模式切换：旧连接完成准备后才停止，防火墙覆盖整个交接和回滚阶段。
use crate::*;

pub(super) fn finish(core: &mut Core) -> Result<(), String> {
    if !core.switch_guard {
        return Ok(());
    }
    // 系统代理直到 TUN 确认可用后才恢复；新系统代理已由 spawn_core 设置好。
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
    Ok(())
}

pub(super) fn switch(
    core: &mut Core,
    app: Option<&AppHandle>,
    target: &str,
    config: Option<&str>,
) -> Result<(), String> {
    let path = core
        .config_path
        .clone()
        .ok_or("native.importSubscriptionFirst")?;
    let original = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    // 节点热切换只更新运行中的选择器，前端传入当前配置，避免模式切换回到旧节点。
    let profile = config.unwrap_or(&original);
    let mut candidate: serde_json::Value =
        serde_json::from_str(&core.network.apply_to_config(profile)?).map_err(|e| e.to_string())?;
    tun::configure(&mut candidate, target == "tun", &core.network.tun)?;
    // 提前检查特权服务白名单；配置错误不能破坏仍可用的旧连接。
    tray_speed::Endpoint::new()?.configure(&mut candidate);
    airport_tun_service::safe_config(candidate)?;
    if let Some(gate) = &core.startup_gate {
        gate.wait();
    }
    tun_service::protect_switch(
        core.tun_credentials
            .as_deref()
            .ok_or("native.tunServiceNotInitialized")?,
    )?;
    core.switch_guard = true;
    // 服务进程拥有防火墙可识别的身份，系统代理模式也能在保护期间完成连通性验证。
    core.service_core = true;
    core.auto_reconnect = false;
    core.recovery.reset();
    core.apply(ConnEvent::CoreExited)?;
    core.message = "status.connecting".into();
    if let Some(app) = app {
        emit_state(app, core);
    }
    let previous = core.mode.clone();
    let result = (|| {
        stop_child(core)?;
        core.traffic_endpoint = None;
        storage::write_private(&path, profile.as_bytes())?;
        core.mode = target.to_owned();
        spawn_core(core, app)?;
        finish(core)
    })();
    if let Err(error) = result {
        if core.phase == Phase::Connected {
            // 新代理已可用，仅提交应答失败时状态可能不确定：保留它，不能再拆掉已生效的通路。
            core.auto_reconnect = true;
            core.record_recovery_intent(true);
            core.message = error.clone();
            guard_notice(core);
            return Err(core.message.clone());
        }
        // 回滚也处于同一保护区，绝不能调用会释放防火墙的 stop_core。
        let rollback = (|| {
            stop_child(core)?;
            restore_active_proxy(core)?;
            storage::write_private(&path, profile.as_bytes())?;
            core.mode = previous.clone();
            core.phase = Phase::Reconnecting;
            spawn_core(core, app)?;
            finish(core)
        })();
        core.mode = previous;
        if let Err(rollback_error) = rollback {
            if core.phase == Phase::Connected {
                // 回滚已就绪但解除保护的应答不确定时，同样不能拆除已验证的连接。
                core.auto_reconnect = true;
                core.record_recovery_intent(true);
                core.message = rollback_error;
                guard_notice(core);
                return Err(core.message.clone());
            }
            // 两种模式都启动失败时保持阻断，等待重试或用户明确断开。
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
    // 同模式在线重载（规则/全局、代理链、规则集开关）走同一条事务：预检失败时旧连接
    // 和旧配置原样保留，不能像旧实现那样先断开、把用户暴露在直连上。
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
        core.traffic_endpoint = Some(tray_speed::Endpoint::new().unwrap());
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
