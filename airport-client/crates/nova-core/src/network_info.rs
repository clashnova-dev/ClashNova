use crate::{connection::Phase, engine::Core, traffic::Endpoint};
use serde::Serialize;
use std::{
    net::{IpAddr, ToSocketAddrs},
    sync::{mpsc, Arc, Mutex, MutexGuard, TryLockError},
    thread,
    time::{Duration, Instant},
};
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitInfo {
    pub ip: String,
    country: String,
    pub via_proxy: bool,
    checked_at: String,
    geo: Option<GeoInfo>,
    source: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeoInfo {
    asn: Option<u64>,
    isp: String,
    organization: String,
    region: String,
    city: String,
    timezone: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
}
fn parse_geo(raw: &[u8], via_proxy: bool) -> Result<ExitInfo, String> {
    let data: serde_json::Value =
        serde_json::from_slice(raw).map_err(|_| "native.geoDataInvalid")?;
    if data["success"] != true {
        return Err("native.geoUnavailable".into());
    }
    let text = |value: &serde_json::Value| {
        value
            .as_str()
            .unwrap_or("")
            .chars()
            .take(160)
            .collect::<String>()
    };
    let ip = data["ip"]
        .as_str()
        .ok_or("native.exitIpMissing")?
        .parse::<IpAddr>()
        .map_err(|_| "native.exitIpInvalid")?;
    let country = data["country_code"]
        .as_str()
        .filter(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_uppercase()))
        .unwrap_or("");
    Ok(ExitInfo {
        ip: ip.to_string(),
        country: country.into(),
        via_proxy,
        checked_at: chrono::Utc::now().to_rfc3339(),
        source: "IPWHOIS".into(),
        geo: Some(GeoInfo {
            asn: data["connection"]["asn"]
                .as_u64()
                .filter(|n| *n <= u32::MAX as u64),
            isp: text(&data["connection"]["isp"]),
            organization: text(&data["connection"]["org"]),
            region: text(&data["region"]),
            city: text(&data["city"]),
            timezone: text(&data["timezone"]["id"]),
            latitude: data["latitude"]
                .as_f64()
                .filter(|n| n.is_finite() && (-90.0..=90.0).contains(n)),
            longitude: data["longitude"]
                .as_f64()
                .filter(|n| n.is_finite() && (-180.0..=180.0).contains(n)),
        }),
    })
}
fn parse_trace(text: &str, via_proxy: bool) -> Result<ExitInfo, String> {
    let field = |key: &str| text.lines().find_map(|line| line.strip_prefix(key));
    let ip = field("ip=")
        .ok_or("native.exitIpMissing")?
        .parse::<IpAddr>()
        .map_err(|_| "native.exitIpInvalid")?;
    let country = field("loc=")
        .filter(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_uppercase()))
        .unwrap_or("");
    Ok(ExitInfo {
        ip: ip.to_string(),
        country: country.into(),
        via_proxy,
        checked_at: chrono::Utc::now().to_rfc3339(),
        geo: None,
        source: "Cloudflare".into(),
    })
}
/// The core for a quick look. Others look in the same instant (the parts of a full check start
/// together), so that is waited out; a connect or a switch, which holds it for seconds, is still
/// reported almost at once.
fn observe(state: &Mutex<Core>) -> Result<MutexGuard<'_, Core>, &'static str> {
    let deadline = Instant::now() + Duration::from_millis(50);
    loop {
        match state.try_lock() {
            Ok(core) => return Ok(core),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(1))
            }
            Err(_) => return Err("native.connectionStateBusy"),
        }
    }
}
fn current(state: &Mutex<Core>) -> Result<(Option<Endpoint>, u16), String> {
    let core = observe(state)?;
    if core.switch_guard || !matches!(core.phase, Phase::Idle | Phase::Failed | Phase::Connected) {
        return Err("native.connectionStateBusy".into());
    }
    Ok((
        if core.phase == Phase::Connected {
            Some(
                core.traffic_endpoint
                    .clone()
                    .ok_or("native.localProxyUnavailable")?,
            )
        } else {
            None
        },
        core.network.proxy_port,
    ))
}
async fn bounded(response: reqwest::Response) -> Result<Vec<u8>, String> {
    bounded_response(response, 65536).await
}
async fn bounded_response(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "native.networkInfoReadFailed")?
    {
        if bytes.len() + chunk.len() > limit {
            return Err("native.networkInfoTooLarge".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
pub async fn get_exit_info(
    state: &Mutex<Core>,
    via_proxy: Option<bool>,
) -> Result<ExitInfo, String> {
    let (endpoint, port) = current(state)?;
    // The path the frontend asked for has to still hold: the gap during a reconnect must not
    // degrade a proxied query into a direct one.
    validate_exit_path(via_proxy, endpoint.is_some())?;
    let result = query_exit_info(endpoint.as_ref().map(|_| port)).await?;
    if current(state)? != (endpoint, port) {
        return Err("native.networkChangedRecheckExit".into());
    }
    Ok(result)
}

fn validate_exit_path(expected: Option<bool>, actual: bool) -> Result<(), String> {
    if expected.is_some_and(|expected| expected != actual) {
        Err("native.networkChangedRecheckExit".into())
    } else {
        Ok(())
    }
}

/// Base reqwest builder shared by this module's probes: never use the OS proxy, never follow
/// redirects, and bound every request by `timeout`. Callers add their own proxy and call build().
fn base_client_builder(timeout: Duration) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
}

pub async fn query_exit_info(proxy_port: Option<u16>) -> Result<ExitInfo, String> {
    let mut builder = base_client_builder(Duration::from_secs(8));
    if let Some(port) = proxy_port {
        builder = builder.proxy(
            reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
                .map_err(|_| "native.localProxyUnavailable")?,
        );
    }
    let client = builder
        .build()
        .map_err(|_| "native.exitCheckClientFailed")?;
    // One geolocation request follows the same proxy path as the detected IP.
    // On provider/rate-limit failure retain basic IP information via trace.
    if let Ok(response) = client
        .get("https://ipwho.is/")
        .timeout(Duration::from_secs(5))
        .send()
        .await
    {
        if response.status().is_success() {
            if let Ok(raw) = bounded(response).await {
                if let Ok(info) = parse_geo(&raw, proxy_port.is_some()) {
                    return Ok(info);
                }
            }
        }
    }
    let response = client
        .get("https://www.cloudflare.com/cdn-cgi/trace")
        .send()
        .await
        .map_err(|_| "native.exitIpQueryFailed")?
        .error_for_status()
        .map_err(|_| "native.exitCheckUnavailable")?;
    let raw = bounded(response).await?;
    parse_trace(
        std::str::from_utf8(&raw).map_err(|_| "native.exitCheckFormatInvalid")?,
        proxy_port.is_some(),
    )
}

#[derive(Serialize)]
pub struct AutoSelection {
    tag: String,
    delay: Option<u64>,
    delays: std::collections::HashMap<String, u64>,
}

fn parse_auto_selection(value: &serde_json::Value) -> Option<AutoSelection> {
    let proxies = value.get("proxies")?.as_object()?;
    let group = proxies.get("__airport_auto__")?;
    let tag = group["now"]
        .as_str()
        .filter(|tag| !tag.is_empty())?
        .to_owned();
    let latest_delay = |proxy: &serde_json::Value| {
        proxy["history"].as_array()?.last()?["delay"]
            .as_u64()
            .filter(|delay| *delay > 0)
    };
    // Only expose members of our URLTest group, never unrelated imported outbounds.
    let delays: std::collections::HashMap<String, u64> = group["all"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|member| {
            let tag = member.as_str()?;
            Some((tag.to_owned(), latest_delay(proxies.get(tag)?)?))
        })
        .collect();
    let delay = delays.get(&tag).copied().or_else(|| latest_delay(group));
    Some(AutoSelection { tag, delay, delays })
}
/// A lazily cached no-proxy client. `get_auto_selection` polls every 5s, and reusing the client
/// saves rebuilding it each time - TLS and connection-pool setup included - while keeping the
/// connection to the local Clash API alive.
fn auto_selection_client() -> Result<&'static reqwest::Client, &'static str> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let client = base_client_builder(Duration::from_secs(3))
        .build()
        .map_err(|_| "native.autoNodeClientFailed")?;
    Ok(CLIENT.get_or_init(|| client))
}

pub async fn get_auto_selection(
    state: &Mutex<Core>,
) -> Result<Option<AutoSelection>, String> {
    let (endpoint, _) = current(state)?;
    let Some(ref endpoint) = endpoint else {
        return Ok(None);
    };
    let client = auto_selection_client()?;
    let response = endpoint
        .request(client, reqwest::Method::GET, "/proxies")
        .send()
        .await
        .map_err(|_| "native.autoNodeUnavailable")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let raw = bounded_response(
        response
            .error_for_status()
            .map_err(|_| "native.autoNodeUnavailable")?,
        8 * 1024 * 1024,
    )
    .await?;
    let value: serde_json::Value =
        serde_json::from_slice(&raw).map_err(|_| "native.autoNodeDataInvalid")?;
    if current(state)?.0.as_ref() != Some(endpoint) {
        return Err("native.connectionSessionChanged".into());
    }
    Ok(parse_auto_selection(&value))
}

/// Hot-switch the exit node on the running core through the Clash API selector, so the
/// connection is never torn down (existing connections keep flowing; new ones use the new
/// node). Only valid while connected. The caller falls back to a full profile re-apply for
/// anything that changes outbound topology or routing (the auto URLTest group, multi-hop
/// chains, route mode) — those cannot be expressed by the selector's default alone. `tag`
/// must already be a member of the "select" selector group built into the running config.
pub async fn select_node(
    state: &Mutex<Core>, tag: String, selector: Option<String>) -> Result<(), String> {
    let (endpoint, _) = current(state)?;
    let Some(endpoint) = endpoint else {
        return Err("native.nodeSwitchNotConnected".into());
    };
    let client = auto_selection_client()?;
    // reqwest has no "json" feature here, so serialize the body ourselves (serde_json escapes the tag).
    let body = serde_json::json!({ "name": tag }).to_string();
    // The policy name is encoded as one URL path segment, so a non-ASCII character, a slash or a
    // space cannot change which API path is hit.
    let selector = selector.as_deref().unwrap_or("select");
    let mut path = reqwest::Url::parse("http://localhost/proxies/").map_err(|_| "native.nodeSwitchFailed")?;
    path.path_segments_mut().map_err(|_| "native.nodeSwitchFailed")?.pop_if_empty().push(selector);
    endpoint
        .request(client, reqwest::Method::PUT, path.path())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| "native.nodeSwitchFailed")?
        .error_for_status()
        .map_err(|_| "native.nodeSwitchFailed")?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepairDiagnostics {
    connection: &'static str,
    system_proxy: &'static str,
    system_proxy_error: Option<String>,
}

#[cfg(not(windows))]
fn system_proxy_matches(port: u16) -> Result<bool, String> {
    crate::unix_proxy::matches_current(port)
}

#[cfg(windows)]
fn system_proxy_matches(port: u16) -> Result<bool, String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .map_err(|error| error.to_string())?;
    let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
    let server: String = key.get_value("ProxyServer").unwrap_or_default();
    let pac: String = key.get_value("AutoConfigURL").unwrap_or_default();
    Ok(enabled == 1 && server == format!("127.0.0.1:{port}") && pac.is_empty())
}

fn repair_diagnostics(
    phase: Phase,
    mode: &str,
    listener_ready: bool,
    pending_restore: bool,
    proxy: Option<Result<bool, String>>,
) -> RepairDiagnostics {
    let connection = if phase == Phase::Connected {
        if listener_ready {
            "ok"
        } else {
            "problem"
        }
    } else if phase == Phase::Failed {
        "problem"
    } else {
        "off"
    };
    let (system_proxy, system_proxy_error) = if phase == Phase::Connected && mode == "system" {
        match proxy {
            Some(Ok(true)) => ("ok", None),
            Some(Ok(false)) => ("problem", None),
            Some(Err(error)) => ("unknown", Some(error)),
            None => ("unknown", None),
        }
    } else if phase != Phase::Connected && pending_restore {
        ("problem", None)
    } else {
        ("off", None)
    };
    RepairDiagnostics {
        connection,
        system_proxy,
        system_proxy_error,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkCheck {
    repair: RepairDiagnostics,
    local_ok: bool,
    proxy: String,
    dns_ok: bool,
    exit_ip: String,
    direct_ip: String,
    ipv6_ip: String,
    proxy_ipv6_ip: String,
    connected: bool,
    mode: String,
    tun_ipv6: bool,
}

/// One trace request. `no_proxy` skips the operating-system proxy; an explicit port is this app's proxy.
async fn trace(proxy_port: Option<u16>, url: &str) -> (bool, String) {
    let mut builder = base_client_builder(Duration::from_secs(5));
    if let Some(port) = proxy_port {
        let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{port}")) else {
            return (false, String::new());
        };
        builder = builder.proxy(proxy);
    }
    let Ok(client) = builder.build() else {
        return (false, String::new());
    };
    let Ok(response) = client.get(url).send().await else {
        return (false, String::new());
    };
    if !response.status().is_success() {
        return (false, String::new());
    }
    let Ok(raw) = bounded(response).await else {
        return (false, String::new());
    };
    let text = String::from_utf8_lossy(&raw);
    let ip = parse_trace(&text, false)
        .map(|info| info.ip)
        .unwrap_or_default();
    (!ip.is_empty(), ip)
}

async fn proxy_trace(connected: bool, port: u16) -> (bool, String) {
    if connected && port > 0 {
        trace(Some(port), "https://www.cloudflare.com/cdn-cgi/trace").await
    } else {
        (false, String::new())
    }
}

/// Cross-checks the system resolver against several domains. One success is enough, so a single
/// blocked domain does not get reported as a DNS failure.
async fn dns_resolves() -> bool {
    dns_resolves_with(
        |host| {
            (host, 443u16)
                .to_socket_addrs()
                .map(|mut addrs| addrs.next().is_some())
                .unwrap_or(false)
        },
        Duration::from_secs(4),
    )
    .await
}

async fn dns_resolves_with<F>(lookup: F, budget: Duration) -> bool
where
    F: Fn(&'static str) -> bool + Send + Sync + 'static,
{
    const HOSTS: [&str; 3] = ["one.one.one.one", "www.apple.com", "www.baidu.com"];
    let (tx, rx) = mpsc::channel();
    let lookup = Arc::new(lookup);
    for host in HOSTS {
        let tx = tx.clone();
        let lookup = lookup.clone();
        thread::spawn(move || {
            let _ = tx.send(lookup(host));
        });
    }
    drop(tx);
    let start = Instant::now();
    loop {
        match rx.try_recv() {
            Ok(true) => return true,
            Ok(false) => continue,
            Err(mpsc::TryRecvError::Disconnected) => return false,
            Err(mpsc::TryRecvError::Empty) => {
                if start.elapsed() >= budget {
                    return false;
                }
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
        }
    }
}

/// Local network, proxy, DNS and IPv6 run together. Nothing here changes the system proxy.
pub async fn network_check(
    state: &Mutex<Core>) -> Result<NetworkCheck, String> {
    // Capture identity as well as settings: reconnecting to another node must invalidate
    // in-flight observations, even when the new connection uses the same local port.
    let snapshot = || -> Result<_, String> {
        let core = observe(state)?;
        if !matches!(core.phase, Phase::Idle | Phase::Failed | Phase::Connected) {
            return Err("native.connectionStateBusy".into());
        }
        Ok((
            core.phase,
            core.mode.clone(),
            core.network.tun.ipv6,
            core.network.proxy_port,
            core.traffic_endpoint.clone(),
            core.proxy_backup.is_some()
                || core
                    .proxy_backup_path
                    .as_ref()
                    .is_some_and(|path| path.exists()),
        ))
    };
    let before = snapshot()?;
    let (phase, mode, tun_ipv6, port, _, pending_restore) = before.clone();
    let connected = phase == Phase::Connected;
    let diagnostic_mode = mode.clone();
    let (direct, v6, proxied, proxy_v6, dns_ok, repair) = tokio::join!(
        trace(None, "https://www.cloudflare.com/cdn-cgi/trace"),
        trace(None, "https://ipv6.cloudflare.com/cdn-cgi/trace"),
        proxy_trace(connected, port),
        async {
            if connected && port > 0 {
                trace(Some(port), "https://ipv6.cloudflare.com/cdn-cgi/trace").await
            } else {
                (false, String::new())
            }
        },
        dns_resolves(),
        tokio::task::spawn_blocking(move || {
            let listener_ready = connected
                && std::net::TcpStream::connect_timeout(
                    &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
                    Duration::from_millis(300),
                )
                .is_ok();
            let proxy =
                (connected && diagnostic_mode == "system").then(|| system_proxy_matches(port));
            repair_diagnostics(
                phase,
                &diagnostic_mode,
                listener_ready,
                pending_restore,
                proxy,
            )
        }),
    );
    let repair = repair.map_err(|error| error.to_string())?;
    if snapshot()? != before {
        return Err("native.networkChangedRecheckExit".into());
    }
    let proxy_ipv6_ip = if proxy_v6.0 && proxy_v6.1.contains(':') {
        proxy_v6.1
    } else {
        String::new()
    };
    let ipv6_ip = if v6.0 && v6.1.contains(':') {
        v6.1
    } else {
        String::new()
    };
    let proxy = if !connected {
        "off"
    } else if proxied.0 {
        "ok"
    } else {
        "fail"
    };
    // A failed proxy probe must never present the direct IP as a successful proxy exit.
    let exit_ip = if connected {
        proxied.1
    } else {
        direct.1.clone()
    };
    let direct_ip = if mode != "tun" {
        direct.1
    } else {
        String::new()
    };
    Ok(NetworkCheck {
        repair,
        local_ok: direct.0,
        proxy: proxy.into(),
        dns_ok,
        exit_ip,
        direct_ip,
        ipv6_ip,
        proxy_ipv6_ip,
        connected,
        mode,
        tun_ipv6,
    })
}

#[cfg(test)]
mod tests {
    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn repair_distinguishes_disabled_proxy_from_failure() {
        let idle =
            super::repair_diagnostics(crate::connection::Phase::Idle, "system", false, false, None);
        assert_eq!(idle.connection, "off");
        assert_eq!(idle.system_proxy, "off");
        let failed = super::repair_diagnostics(
            crate::connection::Phase::Failed,
            "system",
            false,
            true,
            None,
        );
        assert_eq!(failed.connection, "problem");
        assert_eq!(failed.system_proxy, "problem");
        for mode in ["tun", "manual"] {
            let result = super::repair_diagnostics(
                crate::connection::Phase::Connected,
                mode,
                true,
                false,
                None,
            );
            assert_eq!(result.connection, "ok");
            assert_eq!(result.system_proxy, "off");
        }
    }

    #[test]
    fn repair_reads_listener_and_system_configuration_not_external_http() {
        use crate::connection::Phase;
        let ready =
            super::repair_diagnostics(Phase::Connected, "system", true, false, Some(Ok(true)));
        assert_eq!(ready.connection, "ok");
        assert_eq!(ready.system_proxy, "ok");
        let mismatch =
            super::repair_diagnostics(Phase::Connected, "system", false, false, Some(Ok(false)));
        assert_eq!(mismatch.connection, "problem");
        assert_eq!(mismatch.system_proxy, "problem");
        let unreadable = super::repair_diagnostics(
            Phase::Connected,
            "system",
            true,
            false,
            Some(Err("permission denied".into())),
        );
        assert_eq!(unreadable.system_proxy, "unknown");
        assert_eq!(
            unreadable.system_proxy_error.as_deref(),
            Some("permission denied")
        );
    }

    #[test]
    fn dns_succeeds_if_an_alternative_domain_resolves() {
        run(async {
            assert!(
                super::dns_resolves_with(
                    |host| host == "www.baidu.com",
                    std::time::Duration::from_secs(1)
                )
                .await
            );
            assert!(!super::dns_resolves_with(|_| false, std::time::Duration::from_secs(1)).await);
        });
    }

    #[test]
    fn dns_returns_without_waiting_for_a_stalled_domain() {
        run(async {
            let started = std::time::Instant::now();
            assert!(
                super::dns_resolves_with(
                    |host| {
                        if host == "one.one.one.one" {
                            std::thread::sleep(std::time::Duration::from_millis(300));
                        }
                        host == "www.apple.com"
                    },
                    std::time::Duration::from_millis(150)
                )
                .await
            );
            assert!(started.elapsed() < std::time::Duration::from_millis(250));
            assert!(
                !super::dns_resolves_with(
                    |_| {
                        std::thread::sleep(std::time::Duration::from_millis(300));
                        false
                    },
                    std::time::Duration::from_millis(40)
                )
                .await
            );
        });
    }

    use super::*;
    #[test]
    fn exit_query_never_falls_back_from_connected_or_switching_to_direct() {
        let mut core = Core::new();
        core.phase = Phase::Connected;
        let state = Arc::new(Mutex::new(core));
        assert!(matches!(current(&state), Err(error) if error == "native.localProxyUnavailable"));
        state.lock().unwrap().phase = Phase::Failed;
        state.lock().unwrap().switch_guard = true;
        assert!(current(&state).is_err());
        state.lock().unwrap().switch_guard = false;
        assert!(current(&state).unwrap().0.is_none());
        assert!(validate_exit_path(Some(true), false).is_err());
        assert!(validate_exit_path(Some(false), true).is_err());
        assert!(validate_exit_path(Some(true), true).is_ok());
        assert!(validate_exit_path(None, false).is_ok());
    }
    #[test]
    fn a_momentary_holder_does_not_make_the_state_busy() {
        let state = Arc::new(Mutex::new(Core::new()));
        let held = state.clone();
        let (ready, wait) = mpsc::channel();
        let holder = thread::spawn(move || {
            let _core = held.lock().unwrap();
            ready.send(()).unwrap();
            thread::sleep(Duration::from_millis(10));
        });
        wait.recv().unwrap();
        assert!(current(&state).is_ok());
        holder.join().unwrap();
        let _core = state.lock().unwrap();
        assert!(current(&state).is_err());
    }
    #[test]
    fn automatic_selection_returns_all_valid_member_histories() {
        let frame = serde_json::json!({"proxies": {
            "__airport_auto__": {"now":"a", "all":["a","b","failed","untested"], "history":[{"delay":80}]},
            "a": {"history":[{"delay":100},{"delay":80}]},
            "b": {"history":[{"delay":150}]},
            "failed": {"history":[{"delay":0}]},
            "untested": {"history":[]},
            "unrelated": {"history":[{"delay":1}]}
        }});
        let result = parse_auto_selection(&frame).unwrap();
        assert_eq!(result.tag, "a");
        assert_eq!(result.delay, Some(80));
        assert_eq!(result.delays.len(), 2);
        assert_eq!(result.delays.get("b"), Some(&150));
        assert!(parse_auto_selection(&serde_json::json!({"proxies":{}})).is_none());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn trace_rejects_success_status_without_valid_ip() {
        for body in [
            "<html>captive portal</html>",
            "ip=invalid\n",
            "ip=8.8.8.8\nloc=US\n",
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let server = std::thread::spawn(move || {
                use std::io::{Read, Write};
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = [0; 2048];
                stream.read(&mut request).unwrap();
                stream.write_all(response.as_bytes()).unwrap();
            });
            let result = trace(None, &format!("http://{address}")).await;
            assert_eq!(result.0, body.starts_with("ip=8.8.8.8"));
            server.join().unwrap();
        }
    }
    #[test]
    fn geolocation_validates_success_ip_and_coordinates() {
        let info=parse_geo(br#"{"success":true,"ip":"203.0.113.10","country_code":"SG","region":"Singapore","city":"Singapore","latitude":1.3,"longitude":999,"connection":{"asn":64512,"isp":"Example ISP","org":"Example Org"},"timezone":{"id":"Asia/Singapore"}}"#,true).unwrap();
        let geo = info.geo.unwrap();
        assert_eq!(geo.asn, Some(64512));
        assert_eq!(geo.latitude, Some(1.3));
        assert_eq!(geo.longitude, None);
        assert_eq!(geo.isp, "Example ISP");
        assert!(parse_geo(br#"{"success":false,"ip":"203.0.113.10"}"#, false).is_err());
        assert!(parse_geo(br#"{"success":true,"ip":"invalid"}"#, false).is_err());
    }
    #[test]
    fn parses_only_valid_public_network_metadata() {
        let v = parse_trace("fl=secret\nip=203.0.113.12\nloc=SG\n", true).unwrap();
        assert_eq!(v.ip, "203.0.113.12");
        assert_eq!(v.country, "SG");
        assert!(v.via_proxy);
        assert!(parse_trace("ip=bad\nloc=SG", false).is_err());
        assert_eq!(
            parse_trace("ip=2001:db8::1\nloc=<html>", false)
                .unwrap()
                .country,
            ""
        );
    }
}
