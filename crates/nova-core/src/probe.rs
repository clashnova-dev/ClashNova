use crate::message::{msg, text};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    error::Error as StdError,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

static SESSION: Mutex<Option<Arc<Session>>> = Mutex::new(None);
static SEQUENCE: AtomicUsize = AtomicUsize::new(0);
static ACTIVE: AtomicUsize = AtomicUsize::new(0);
static STOPPING: AtomicBool = AtomicBool::new(false);
/// The ceiling on concurrent probes, the same as the UI's speed-test concurrency limit (the 1-64
/// clamp in src/lib/preferences.ts). It is the backend's backstop: the frontend already clamps its
/// worker count to the same value, and keeping the two aligned is what stops a node from being
/// written off as failed under heavy concurrency.
const MAX_ACTIVE_PROBES: usize = 64;
/// The 10s timing window, shared by download and upload. What it costs scales with the measured
/// speed, roughly speed x 10s (100Mbps is about 125MB, 1Gbps about 1.25GB), and that is the figure
/// the speed-test dialog warns the user about. MAX_BYTES is only a safety ceiling against a timer
/// going wrong; up to around 1.7Gbps the window is what governs. Download progress is reported
/// every 250ms, upload only once the server has confirmed receipt.
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const WINDOW: Duration = Duration::from_secs(10);
const EMIT_EVERY: Duration = Duration::from_millis(250);
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::SeqCst);
    }
}
struct Process(Mutex<Child>);
impl Process {
    fn stop(&self) {
        let mut child = self.0.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        self.stop();
    }
}
struct Session {
    id: String,
    process: Process,
    ports: HashMap<String, u16>,
    /// Servers between this machine and each probed node: 1 for a node dialled directly,
    /// more when it is reached through a chain. A probe has to budget for every hop.
    hops: HashMap<String, u32>,
    cancelled: AtomicBool,
    _file: tempfile::NamedTempFile,
}
impl Session {
    fn stop(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.process.stop();
    }
}

/// Holds the session reference, so the whole probe goes through that node's isolated inbound and
/// never falls back to a direct connection.
pub struct ProbeTarget {
    session: Arc<Session>,
    pub port: u16,
}
impl ProbeTarget {
    pub fn cancelled(&self) -> bool {
        self.session.cancelled.load(Ordering::SeqCst)
    }
}
pub fn target(id: &str, tag: &str) -> Result<ProbeTarget, String> {
    let session = SESSION
        .lock()
        .unwrap()
        .as_ref()
        .filter(|s| s.id == id)
        .cloned()
        .ok_or("native.probeEnded")?;
    if session.cancelled.load(Ordering::SeqCst) {
        return Err("native.probeStopped".into());
    }
    let port = *session.ports.get(tag).ok_or("native.probeNodeNotFound")?;
    Ok(ProbeTarget { session, port })
}

fn isolated_config(raw: &str, targets: &[(String, u16)]) -> Result<Value, String> {
    if raw.len() > crate::network_settings::MAX_CONFIG_BYTES {
        return Err("native.configTooLarge".into());
    }
    if targets.is_empty() || targets.len() > 512 {
        return Err("native.probeNodeCount".into());
    }
    let source: Value = serde_json::from_str(raw).map_err(|_| "native.configInvalid")?;
    // Only the outbounds (and endpoints they may detour through) are retained below;
    // validate them before starting a local process.
    airport_tun_service::validate_profile_options(&source["outbounds"])?;
    if !source["endpoints"].is_null() {
        airport_tun_service::validate_profile_options(&source["endpoints"])?;
    }
    let outbounds = source["outbounds"]
        .as_array()
        .ok_or("native.configNoNodes")?;
    // 只启动本批节点及其依赖，避免无关的自动测速组同时发起请求。
    let endpoints = source["endpoints"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let by_tag: HashMap<_, _> = outbounds
        .iter()
        .chain(endpoints)
        .filter_map(|item| Some((item["tag"].as_str()?, item)))
        .collect();
    let mut needed = HashSet::new();
    let mut pending = Vec::new();
    for (tag, _) in targets {
        if !by_tag
            .get(tag.as_str())
            .is_some_and(|node| node["server"].is_string())
        {
            return Err("native.probeNodeNotFound".into());
        }
        pending.push(tag.as_str());
    }
    while let Some(tag) = pending.pop() {
        if !needed.insert(tag) {
            continue;
        }
        let item = by_tag.get(tag).ok_or("native.probeNodeNotFound")?;
        if let Some(detour) = item["detour"].as_str().filter(|v| !v.is_empty()) {
            pending.push(detour);
        }
        if let Some(members) = item["outbounds"].as_array() {
            pending.extend(members.iter().filter_map(Value::as_str));
        }
    }
    let mut inbounds = Vec::new();
    let mut rules = Vec::new();
    for (index, (tag, port)) in targets.iter().enumerate() {
        let inbound = format!("probe-{index}");
        inbounds
            .push(json!({"type":"mixed","tag":inbound,"listen":"127.0.0.1","listen_port":port}));
        rules.push(json!({"inbound":[inbound],"action":"route","outbound":tag}));
    }
    // The isolated config replaces the profile's dns section, so a per-outbound
    // `domain_resolver` would reference a server that no longer exists and the core would
    // refuse the whole probe config; the probe's default_domain_resolver covers every dial.
    let probe_items = |items: &[Value]| -> Vec<Value> {
        items
            .iter()
            .filter(|item| item["tag"].as_str().is_some_and(|tag| needed.contains(tag)))
            .map(|item| {
                let mut item = item.clone();
                if let Some(map) = item.as_object_mut() {
                    map.remove("domain_resolver");
                }
                item
            })
            .collect()
    };
    // One shared core, an isolated local inbound per node; never inherit TUN/API/provider routing.
    // sing-box 1.14 dials a domain only through a domain resolver. Without one, a Hysteria2
    // (UDP) node follows a dead IPv6 answer until this probe's budget runs out and shows as a timeout.
    let mut config = json!({
        "log": {"disabled": true},
        "dns": {"servers": [{"type": "local", "tag": "probe-dns"}]},
        "inbounds": inbounds,
        "outbounds": probe_items(outbounds),
        "route": {
            "rules": rules,
            "final": targets[0].0,
            "auto_detect_interface": true,
            "default_domain_resolver": {"server": "probe-dns", "strategy": "prefer_ipv4"}
        }
    });
    // Endpoints (for example WireGuard) ride along so an outbound that detours through one
    // keeps a valid reference; they were validated above.
    let endpoints = probe_items(endpoints);
    if !endpoints.is_empty() {
        config["endpoints"] = Value::Array(endpoints);
    }
    Ok(config)
}

pub fn begin(raw: String, tags: Vec<String>) -> Result<String, String> {
    if STOPPING.load(Ordering::SeqCst) {
        return Err("native.appQuitting".into());
    }
    // Serialize setup so a cancelled/replaced round cannot leave a second test core behind.
    let mut current = SESSION.lock().unwrap();
    if current.is_some() {
        return Err("native.probeStillRunning".into());
    }
    if tags.is_empty() || tags.len() > 512 {
        return Err("native.probeNodeCount".into());
    }
    let mut listeners = Vec::new();
    let mut targets = Vec::new();
    for tag in tags {
        let socket = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        targets.push((tag, socket.local_addr().map_err(|e| e.to_string())?.port()));
        listeners.push(socket);
    }
    let cfg = isolated_config(&raw, &targets)?;
    let outbounds = cfg["outbounds"].as_array().cloned().unwrap_or_default();
    let hops: HashMap<String, u32> = targets
        .iter()
        .map(|(tag, _)| (tag.clone(), hop_count(&outbounds, tag)))
        .collect();
    let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    file.write_all(
        serde_json::to_string(&cfg)
            .map_err(|e| e.to_string())?
            .as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())?;
    drop(listeners);
    let mut cmd = Command::new(crate::engine::resolve_binary()?);
    let process = Process(Mutex::new(
        crate::hide_console(&mut cmd)
            .args(["run", "-c"])
            .arg(file.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "native.probeCoreSpawnFailed")?,
    ));
    let addr = ([127, 0, 0, 1], targets.last().unwrap().1).into();
    // The first launch after install is a cold start (the OS verifies the binary), which can take
    // well over 3 seconds; the loop still leaves as soon as the port answers.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if STOPPING.load(Ordering::SeqCst) {
            return Err("native.appQuitting".into());
        }
        if process
            .0
            .lock()
            .unwrap()
            .try_wait()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("native.probeConfigRejected".into());
        }
        if TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok() {
            break;
        }
        if Instant::now() >= deadline {
            return Err("native.probeCoreStartTimeout".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let id = SEQUENCE.fetch_add(1, Ordering::SeqCst).to_string();
    *current = Some(Arc::new(Session {
        id: id.clone(),
        process,
        ports: targets.into_iter().collect(),
        hops,
        cancelled: AtomicBool::new(false),
        _file: file,
    }));
    Ok(id)
}
pub fn end(id: &str) {
    let session = {
        let mut current = SESSION.lock().unwrap();
        if current.as_ref().is_some_and(|s| s.id == id) {
            current.take()
        } else {
            None
        }
    };
    if let Some(session) = session {
        session.stop();
    }
}
pub fn stop_all() {
    STOPPING.store(true, Ordering::SeqCst);
    let session = SESSION.lock().unwrap().take();
    if let Some(session) = session {
        session.stop();
    }
}
#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DelayResult {
    delay: u32,
    cold_delay: u32,
    warmed: bool,
}

/// Turn a failed probe request into a message that keeps the real cause. Only a genuine
/// timeout is reported as one; a DNS, TLS, refused-connection, authentication or proxy-tunnel
/// failure keeps its own reason instead of being hidden behind "timed out". TLS verification is
/// never relaxed to make a node pass, so a certificate error surfaces here as itself.
fn describe_request_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        return "native.probeTimedOut".into();
    }
    // Walk to the deepest cause so the message carries the concrete reason (e.g. "dns error",
    // "invalid peer certificate", "connection refused") rather than reqwest's generic wrapper.
    let mut cause: &dyn StdError = error;
    while let Some(source) = cause.source() {
        cause = source;
    }
    msg("native.probeFailed", &[("error", text(cause))])
}

/// Endpoints expected to answer a HEAD with 204, in preference order. Some providers
/// block one 204 host (speed-test endpoints are a common target), so a failure on the
/// primary falls back to the next within the same budget instead of marking a working
/// node as dead.
const DELAY_URLS: &[&str] = &[
    "https://cp.cloudflare.com/generate_204",
    "https://www.gstatic.com/generate_204",
    "https://www.google.com/generate_204",
];

/// 在同一节点上重试。仅当所有尝试都超时才报告超时，否则保留首个具体错误。
fn measure_delay_any(
    client: &reqwest::blocking::Client,
    urls: &[&str],
    budget: Duration,
    warm: Duration,
) -> Result<DelayResult, String> {
    let started = Instant::now();
    let mut failure = "native.probeTimedOut".to_string();
    for (index, url) in urls.iter().enumerate() {
        let left = budget.saturating_sub(started.elapsed());
        // Too little budget left for a meaningful attempt; report what we have.
        if index > 0 && left < Duration::from_millis(500) {
            break;
        }
        // Reserve budget for the addresses not tried yet: a primary address timing out silently
        // must not eat the whole allowance of the fallbacks.
        let attempt_budget = left / (urls.len() - index) as u32;
        match measure_delay(
            client,
            url,
            attempt_budget.max(Duration::from_millis(1)),
            warm,
        ) {
            Ok(result) => return Ok(result),
            Err(error) => {
                if failure == "native.probeTimedOut" {
                    failure = error;
                }
            }
        }
    }
    Err(failure)
}

fn measure_delay(
    client: &reqwest::blocking::Client,
    url: &str,
    budget: Duration,
    warm: Duration,
) -> Result<DelayResult, String> {
    let started = Instant::now();
    let first = client
        .head(url)
        .timeout(budget)
        .send()
        .map_err(|error| describe_request_error(&error))?;
    if first.status() != reqwest::StatusCode::NO_CONTENT {
        return Err(msg(
            "native.probeHttpStatus",
            &[("status", text(first.status()))],
        ));
    }
    drop(first);
    let cold_delay = started.elapsed().as_millis().clamp(1, u32::MAX as u128) as u32;
    // The warm-up request draws on the same budget: once the first request is done there must be
    // no further wait for a full warm-up period on top.
    let remaining = budget.saturating_sub(started.elapsed());
    if remaining.is_zero() {
        return Ok(DelayResult {
            delay: cold_delay,
            cold_delay,
            warmed: false,
        });
    }
    let started = Instant::now();
    let second = client.head(url).timeout(warm.min(remaining)).send();
    match second {
        Ok(response) if response.status() == reqwest::StatusCode::NO_CONTENT => Ok(DelayResult {
            delay: started.elapsed().as_millis().clamp(1, u32::MAX as u128) as u32,
            cold_delay,
            warmed: true,
        }),
        _ => Ok(DelayResult {
            delay: cold_delay,
            cold_delay,
            warmed: false,
        }),
    }
}

/// How long a probe may take for a node reached through `hops` servers.
///
/// A single hop is measured in a batch of up to hundreds: a node that cannot answer in seconds
/// is not worth using, and none of them may hold a slot for a minute. A chain is one explicit
/// measurement the user is waiting for, so it gets the time it needs — every hop costs its own
/// TCP and TLS handshake, and a timeout would hide the real cost instead of reporting it.
const fn probe_budget(hops: u32) -> (Duration, Duration) {
    if hops <= 1 {
        (Duration::from_secs(12), Duration::from_secs(2))
    } else {
        (Duration::from_secs(60), Duration::from_secs(10))
    }
}

/// How many servers one outbound dials through: itself, plus every `detour` it names.
/// A loop is counted once, so a malformed profile cannot make this run away.
fn hop_count(outbounds: &[Value], tag: &str) -> u32 {
    let by_tag: HashMap<&str, &Value> = outbounds
        .iter()
        .filter_map(|o| o["tag"].as_str().map(|t| (t, o)))
        .collect();
    let mut hops = 1;
    let mut current = tag;
    let mut seen = HashSet::from([tag]);
    while let Some(outbound) = by_tag.get(current) {
        match outbound["detour"].as_str().filter(|next| !next.is_empty()) {
            Some(next) if seen.insert(next) => {
                hops += 1;
                current = next;
            }
            _ => break,
        }
    }
    hops
}

pub fn delay(id: String, tag: String) -> Result<DelayResult, String> {
    let session = SESSION
        .lock()
        .unwrap()
        .as_ref()
        .filter(|s| s.id == id)
        .cloned()
        .ok_or("native.probeEnded")?;
    if session.cancelled.load(Ordering::SeqCst) {
        return Err("native.probeStopped".into());
    }
    if ACTIVE.fetch_add(1, Ordering::SeqCst) >= MAX_ACTIVE_PROBES {
        ACTIVE.fetch_sub(1, Ordering::SeqCst);
        return Err("native.probeSlotsBusy".into());
    }
    let _slot = Slot;
    let port = session.ports.get(&tag).ok_or("native.probeNodeNotFound")?;
    let (budget, warm) = probe_budget(*session.hops.get(&tag).unwrap_or(&1));
    let client = reqwest::blocking::Client::builder()
        .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|e| e.to_string())?)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    measure_delay_any(&client, DELAY_URLS, budget, warm)
}

#[derive(serde::Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SpeedResult {
    /// The measured average download rate, in Mbps.
    mbps: f64,
    /// The peak instantaneous rate within the window, in Mbps.
    peak_mbps: f64,
    /// How many bytes were downloaded in total.
    bytes: u64,
    /// How long it was actually timed for, in milliseconds.
    millis: u64,
}

fn valid_download(response: &reqwest::blocking::Response) -> bool {
    response.status() != reqwest::StatusCode::NO_CONTENT
        && response.content_length() != Some(0)
        && !response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                let mime = value.to_ascii_lowercase();
                mime.contains("text/html")
                    || mime.contains("application/json")
                    || mime.contains("text/plain")
            })
}

/// Measures one node's download speed. It reuses that node's local port in the isolated test
/// core, streams a stretch of data through the proxy and times it, reporting progress at a fixed
/// interval through `on_progress(instantaneous Mbps, bytes so far)` to drive the frontend's gauge.
///
/// The sources are a set of public large files that need no authentication, tried in order. The
/// window is 10s and the cost scales with the measured speed, roughly speed x 10s (the table in
/// the speed-test dialog); MAX_BYTES (2GiB) is only a safety ceiling, and up to around 1.7Gbps the
/// window is what governs.
pub fn speed<F: Fn(f64, u64)>(
    id: String,
    tag: String,
    on_progress: F,
) -> Result<SpeedResult, String> {
    // Prefer an anycast test endpoint, then fall back to public binary mirrors.
    // This measures the selected node's path to the responding server, not an ISP line limit.
    const SOURCES: &[&str] = &[
        "https://speed.cloudflare.com/__down?bytes=2147483648",
        "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb",
        "https://proof.ovh.net/files/1Gb.dat",
        "https://ash-speed.hetzner.com/1GB.bin",
    ];
    // A common browser UA, which makes it less likely a CDN refuses us outright with a 403 for
    // looking like a script.
    const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

    let session = SESSION
        .lock()
        .unwrap()
        .as_ref()
        .filter(|s| s.id == id)
        .cloned()
        .ok_or("native.probeEnded")?;
    if session.cancelled.load(Ordering::SeqCst) {
        return Err("native.probeStopped".into());
    }
    let port = session.ports.get(&tag).ok_or("native.probeNodeNotFound")?;
    let client = reqwest::blocking::Client::builder()
        .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|e| e.to_string())?)
        // The general-purpose large-file mirrors often redirect across regions or to HTTPS, so a
        // few redirects are allowed; the cap is there to stop a redirect loop.
        .redirect(reqwest::redirect::Policy::limited(3))
        .user_agent(UA)
        // The backstop timeout for the whole request, reading included. In the normal case the
        // 10s window below is what governs.
        .timeout(Duration::from_secs(25))
        // The connect phase, the proxy CONNECT included, gets its own limit so a dead source
        // fails fast and the next one is tried sooner.
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    // Try the sources in turn, keeping the last failure's reason. The first one that answers 2xx
    // is the one measured, and only all of them failing makes the whole call an error.
    let mut response: Option<(reqwest::blocking::Response, Instant)> = None;
    let mut last_error: Option<String> = None;
    for url in SOURCES {
        // Closing the dialog ends the test core, so notice that before retrying the next source
        // rather than starting one for nothing.
        if session.cancelled.load(Ordering::SeqCst) {
            return Err("native.probeStopped".into());
        }
        let started = Instant::now();
        match client
            .get(*url)
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send()
        {
            Ok(resp) if resp.status().is_success() && valid_download(&resp) => {
                response = Some((resp, started));
                break;
            }
            Ok(resp) if resp.status().is_success() => {
                last_error = Some("native.probeInvalidTransfer".into());
            }
            Ok(resp) => {
                last_error = Some(msg(
                    "native.probeHttpStatus",
                    &[("status", text(resp.status()))],
                ));
            }
            Err(error) => last_error = Some(describe_request_error(&error)),
        }
    }
    // SOURCES is not empty, so the loop runs at least once and last_error is always set when
    // nothing matched. The fallback arm exists only to make the types complete; it is unreachable.
    let (response, started) = match response {
        Some(resp) => resp,
        None => return Err(last_error.unwrap_or_else(|| "native.probeTimedOut".into())),
    };

    read_download(
        response,
        started,
        || session.cancelled.load(Ordering::SeqCst),
        on_progress,
    )
}

fn read_download<F: Fn(f64, u64), C: Fn() -> bool>(
    mut response: reqwest::blocking::Response,
    started: Instant,
    cancelled: C,
    on_progress: F,
) -> Result<SpeedResult, String> {
    let mut total: u64 = 0;
    let mut peak: f64 = 0.0;
    let mut window_start = started;
    let mut window_bytes: u64 = 0;
    let mut buf = [0u8; 65536];
    loop {
        // Closing the dialog ends the test core; noticing it here gets us out of the download loop
        // sooner.
        if cancelled() {
            return Err("native.probeStopped".into());
        }
        let read = response.read(&mut buf).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        total += read as u64;
        window_bytes += read as u64;
        let elapsed = window_start.elapsed();
        if elapsed >= EMIT_EVERY {
            let mbps = window_bytes as f64 * 8.0 / 1_000_000.0 / elapsed.as_secs_f64();
            peak = peak.max(mbps);
            on_progress(mbps, total);
            window_start = Instant::now();
            window_bytes = 0;
        }
        if total >= MAX_BYTES || started.elapsed() >= WINDOW {
            break;
        }
    }
    if total == 0 {
        return Err("native.probeInvalidTransfer".into());
    }
    let secs = started.elapsed().as_secs_f64().max(0.001);
    let mbps = total as f64 * 8.0 / 1_000_000.0 / secs;
    Ok(SpeedResult {
        mbps,
        peak_mbps: peak.max(mbps),
        bytes: total,
        millis: started.elapsed().as_millis() as u64,
    })
}

/// Measure completed uploads, not bytes copied into reqwest or the local proxy buffer.
/// Cloudflare acknowledges the received body length in cf-meta-upload-bytes.
fn measure_upload<F: Fn(f64, u64), C: Fn() -> bool>(
    client: &reqwest::blocking::Client,
    url: &str,
    cancelled: C,
    window: Duration,
    on_progress: F,
) -> Result<SpeedResult, String> {
    let started = Instant::now();
    let mut total = 0;
    let mut peak: f64 = 0.0;
    let mut size = 64 * 1024_u64;
    while started.elapsed() < window && total < MAX_BYTES {
        if cancelled() {
            return Err("native.probeStopped".into());
        }
        let bytes = size.min(MAX_BYTES - total);
        let body = vec![0u8; bytes as usize];
        let request_start = Instant::now();
        let response = client
            .post(url)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .body(body)
            .timeout(window.saturating_sub(started.elapsed()) + Duration::from_secs(2))
            .send()
            .map_err(|error| describe_request_error(&error))?;
        if cancelled() {
            return Err("native.probeStopped".into());
        }
        if !response.status().is_success() {
            return Err(msg(
                "native.probeHttpStatus",
                &[("status", text(response.status()))],
            ));
        }
        let received = response
            .headers()
            .get("cf-meta-upload-bytes")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok());
        if received != Some(bytes) {
            return Err("native.probeInvalidTransfer".into());
        }
        // Drain the small acknowledgement so the same connection can be reused.
        response
            .take(4096)
            .read_to_end(&mut Vec::new())
            .map_err(|error| error.to_string())?;
        let elapsed = request_start.elapsed().as_secs_f64().max(0.001);
        total += bytes;
        let mbps = bytes as f64 * 8.0 / 1_000_000.0 / elapsed;
        peak = peak.max(mbps);
        on_progress(mbps, total);
        // Aim for ~2 seconds per acknowledged request; bound both memory and traffic.
        size = ((bytes as f64 / elapsed * 2.0) as u64).clamp(64 * 1024, 64 * 1024 * 1024);
    }
    if total == 0 {
        return Err("native.probeInvalidTransfer".into());
    }
    let elapsed = started.elapsed();
    Ok(SpeedResult {
        mbps: total as f64 * 8.0 / 1_000_000.0 / elapsed.as_secs_f64().max(0.001),
        peak_mbps: peak,
        bytes: total,
        millis: elapsed.as_millis() as u64,
    })
}

pub fn speed_up<F: Fn(f64, u64) + Send + Sync + 'static>(
    id: String,
    tag: String,
    on_progress: F,
) -> Result<SpeedResult, String> {
    let session = SESSION
        .lock()
        .unwrap()
        .as_ref()
        .filter(|s| s.id == id)
        .cloned()
        .ok_or("native.probeEnded")?;
    if session.cancelled.load(Ordering::SeqCst) {
        return Err("native.probeStopped".into());
    }
    let port = session.ports.get(&tag).ok_or("native.probeNodeNotFound")?;
    let client = reqwest::blocking::Client::builder()
        .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|e| e.to_string())?)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(25))
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    // Connectivity endpoints can answer before reading a POST body, so are not upload sinks.
    measure_upload(
        &client,
        "https://speed.cloudflare.com/__up",
        || session.cancelled.load(Ordering::SeqCst),
        WINDOW,
        on_progress,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn local_client() -> reqwest::blocking::Client {
        reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap()
    }

    #[test]
    fn upload_waits_for_server_acknowledgement_and_rejects_false_success() {
        for acknowledgement in [Some(65536), Some(1), None] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    header.push(byte[0]);
                }
                let mut body = vec![0; 65536];
                stream.read_exact(&mut body).unwrap();
                // The local send buffer fills immediately, but the receiver confirms much later.
                std::thread::sleep(Duration::from_millis(300));
                let ack = acknowledgement
                    .map(|n| format!("cf-meta-upload-bytes: {n}\r\n"))
                    .unwrap_or_default();
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\n{ack}Content-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
            });
            let progress = Mutex::new(Vec::new());
            let result = measure_upload(
                &local_client(),
                &format!("http://{address}/__up"),
                || false,
                Duration::from_millis(100),
                |rate, bytes| progress.lock().unwrap().push((rate, bytes)),
            );
            server.join().unwrap();
            if acknowledgement == Some(65536) {
                let result = result.unwrap();
                assert_eq!(result.bytes, 65536);
                assert!(result.millis >= 300);
                assert!(result.mbps > 0.0 && result.mbps <= 1.75);
                assert_eq!(progress.lock().unwrap().len(), 1);
            } else {
                assert_eq!(result.unwrap_err(), "native.probeInvalidTransfer");
                assert!(progress.lock().unwrap().is_empty());
            }
        }
    }

    #[test]
    fn buffered_download_keeps_request_time_and_rejects_error_documents() {
        for content_type in ["application/octet-stream", "text/html", "application/json"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    header.push(byte[0]);
                }
                std::thread::sleep(Duration::from_millis(150));
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: 65536\r\nConnection: close\r\n\r\n").unwrap();
                let _ = stream.write_all(&vec![0; 65536]);
            });
            let started = Instant::now();
            let response = local_client()
                .get(format!("http://{address}/__down"))
                .send()
                .unwrap();
            assert_eq!(
                valid_download(&response),
                content_type == "application/octet-stream"
            );
            if valid_download(&response) {
                let result = read_download(response, started, || false, |_, _| {}).unwrap();
                assert_eq!(result.bytes, 65536);
                assert!(result.millis >= 150);
                assert!(result.mbps > 0.0 && result.mbps <= 3.50);
            }
            server.join().unwrap();
        }
    }

    #[test]
    fn cancelled_upload_sends_nothing() {
        assert_eq!(
            measure_upload(
                &local_client(),
                "http://127.0.0.1:1",
                || true,
                WINDOW,
                |_, _| panic!("no progress after cancellation")
            )
            .unwrap_err(),
            "native.probeStopped"
        );
    }

    #[test]
    fn probes_refuse_subscriptions_that_reference_local_files() {
        let raw = r#"{"outbounds":[{"type":"trojan","tag":"qa","server":"example.invalid","server_port":443,"tls":{"key_path":"/tmp/private.key"}}]}"#;
        assert!(isolated_config(raw, &[("qa".into(), 2080)]).is_err());
    }
    #[test]
    fn head_probe_uses_second_response_and_keeps_cold_measurement() {
        use std::io::{Read, Write};
        for second_status in [204, 503] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                for status in [204, second_status] {
                    let mut request = Vec::new();
                    while !request.ends_with(b"\r\n\r\n") {
                        let mut byte = [0];
                        stream.read_exact(&mut byte).unwrap();
                        request.push(byte[0]);
                    }
                    assert!(request.starts_with(b"HEAD "));
                    write!(stream, "HTTP/1.1 {status} Test\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n").unwrap();
                }
            });
            let client = reqwest::blocking::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap();
            let result = measure_delay(
                &client,
                &format!("http://{address}/generate_204"),
                Duration::from_secs(3),
                Duration::from_secs(3),
            )
            .unwrap();
            assert_eq!(result.warmed, second_status == 204);
            assert!(result.delay > 0 && result.cold_delay > 0);
            if second_status != 204 {
                assert_eq!(result.delay, result.cold_delay);
            }
            server.join().unwrap();
        }
    }

    // When the primary 204 endpoint is unreachable, the fallback's answer still counts;
    // when every endpoint fails, the primary's error is the one reported.
    #[test]
    fn a_blocked_primary_endpoint_falls_back_to_the_next() {
        use std::io::{Read, Write};
        let refused = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            drop(listener); // nothing listens here any more
            format!("http://{address}/generate_204")
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let fallback = format!("http://{}/generate_204", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for _ in 0..2 {
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                assert!(request.starts_with(b"HEAD "));
                write!(
                    stream,
                    "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n"
                )
                .unwrap();
            }
        });
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let result = measure_delay_any(
            &client,
            &[&refused, &fallback],
            Duration::from_secs(10),
            Duration::from_secs(3),
        )
        .unwrap();
        assert!(result.warmed);
        assert!(result.delay > 0 && result.cold_delay > 0);
        server.join().unwrap();

        let error = measure_delay_any(
            &client,
            &[&refused, &refused],
            Duration::from_secs(10),
            Duration::from_secs(3),
        )
        .unwrap_err();
        assert!(
            error.starts_with(r#"{"key":"native.probeFailed""#),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn a_silent_primary_reserves_time_for_the_healthy_fallback() {
        // A listener that never accepts still completes the TCP handshake, but it answers no HTTP.
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let primary = format!("http://{}/generate_204", silent.local_addr().unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let fallback = format!("http://{}/generate_204", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for _ in 0..2 {
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    header.push(byte[0]);
                }
                stream.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n").unwrap();
            }
        });
        let result = measure_delay_any(
            &local_client(),
            &[&primary, &fallback],
            Duration::from_millis(1500),
            Duration::from_millis(200),
        )
        .unwrap();
        assert!(result.warmed);
        server.join().unwrap();
    }

    #[test]
    fn warm_request_cannot_extend_the_shared_measurement_budget() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/generate_204", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for pause in [150, 500] {
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    header.push(byte[0]);
                }
                std::thread::sleep(Duration::from_millis(pause));
                let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n");
            }
        });
        let started = Instant::now();
        let result = measure_delay(
            &local_client(),
            &url,
            Duration::from_millis(300),
            Duration::from_secs(1),
        )
        .unwrap();
        assert!(started.elapsed() < Duration::from_millis(550));
        assert!(!result.warmed);
        assert_eq!(result.delay, result.cold_delay);
        server.join().unwrap();
    }

    // A node that accepts but never answers is the one failure that is honestly a timeout.
    #[test]
    fn a_slow_node_is_reported_as_a_timeout() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let _held = listener.accept();
            std::thread::sleep(Duration::from_millis(400));
        });
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let error = measure_delay(
            &client,
            &format!("http://{address}/generate_204"),
            Duration::from_millis(150),
            Duration::from_millis(150),
        )
        .unwrap_err();
        assert_eq!(error, "native.probeTimedOut");
        server.join().unwrap();
    }

    // A refused connection keeps its own cause instead of masquerading as a timeout.
    #[test]
    fn a_refused_connection_keeps_its_cause() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener); // nothing is listening on the port now
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let error = measure_delay(
            &client,
            &format!("http://{address}/generate_204"),
            // Windows may retry a refused SYN for several seconds. Give the
            // OS time to return its connection error; production probe budgets
            // and the separate unresponsive-node timeout test are unchanged.
            Duration::from_secs(10),
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert_ne!(error, "native.probeTimedOut");
        assert!(
            error.starts_with(r#"{"key":"native.probeFailed""#),
            "unexpected error: {error}"
        );
    }

    // A TLS handshake against a plaintext endpoint fails as a TLS error, never a timeout, and the
    // fix is to report it — not to disable certificate verification so the node "passes".
    #[test]
    fn a_tls_failure_keeps_its_cause() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                drop(stream); // speak no TLS; close the connection immediately
            }
        });
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let error = measure_delay(
            &client,
            &format!("https://{address}/generate_204"),
            Duration::from_secs(2),
            Duration::from_secs(2),
        )
        .unwrap_err();
        assert_ne!(error, "native.probeTimedOut");
        assert!(
            error.starts_with(r#"{"key":"native.probeFailed""#),
            "unexpected error: {error}"
        );
        server.join().unwrap();
    }

    // An unresolvable host fails with its DNS error, not a timeout. `.invalid` never resolves
    // (RFC 6761), so the lookup returns rather than hanging.
    #[test]
    fn a_dns_failure_keeps_its_cause() {
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let error = measure_delay(
            &client,
            "http://clashnova-probe-does-not-exist.invalid/generate_204",
            Duration::from_secs(5),
            Duration::from_secs(5),
        )
        .unwrap_err();
        assert_ne!(error, "native.probeTimedOut");
        assert!(
            error.starts_with(r#"{"key":"native.probeFailed""#),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn routes_each_inbound_only_to_its_node() {
        let cfg=isolated_config(r#"{"outbounds":[{"type":"socks","tag":"one","server":"example.com"},{"type":"socks","tag":"two","server":"example.org"}],"route":{"final":"direct"},"inbounds":[{"type":"tun"}],"experimental":{"clash_api":{"external_controller":"0.0.0.0:9090"}}}"#, &[("one".into(),12345),("two".into(),12346)]).unwrap();
        assert_eq!(cfg["route"]["rules"][0]["outbound"], "one");
        assert_eq!(cfg["route"]["rules"][1]["outbound"], "two");
        assert_eq!(cfg["inbounds"][1]["listen_port"], 12346);
        assert_eq!(cfg["inbounds"][0]["listen"], "127.0.0.1");
        assert!(cfg.get("experimental").is_none());
        assert_eq!(cfg["dns"]["servers"][0]["type"], "local");
        assert_eq!(
            cfg["route"]["default_domain_resolver"]["server"],
            "probe-dns"
        );
        assert_eq!(
            cfg["route"]["default_domain_resolver"]["strategy"],
            "prefer_ipv4"
        );
    }
    #[test]
    fn rejects_unknown_and_empty_targets() {
        assert!(isolated_config(r#"{"outbounds":[]}"#, &[("unknown".into(), 12345)]).is_err());
        assert!(isolated_config(r#"{"outbounds":[]}"#, &[]).is_err());
    }

    // An outbound from the imported config may name a resolver from the original dns section.
    // The isolated config replaces that section, so keeping the reference would leave it dangling
    // and the core refuses the whole config. endpoints come along too, so an outbound that detours
    // to an endpoint keeps its reference (issue #5).
    #[test]
    fn strips_dangling_domain_resolvers_and_keeps_endpoints() {
        let cfg = isolated_config(
            r#"{
                "outbounds":[{"type":"socks","tag":"one","server":"example.com","domain_resolver":"dns-direct","detour":"wg"}],
                "endpoints":[{"type":"wireguard","tag":"wg","domain_resolver":{"server":"dns-direct"}}],
                "dns":{"servers":[{"type":"udp","tag":"dns-direct","server":"223.5.5.5"}]}
            }"#,
            &[("one".into(), 12345)],
        )
        .unwrap();
        assert!(cfg["outbounds"][0].get("domain_resolver").is_none());
        assert_eq!(cfg["outbounds"][0]["detour"], "wg");
        assert_eq!(cfg["endpoints"][0]["tag"], "wg");
        assert!(cfg["endpoints"][0].get("domain_resolver").is_none());
        // The original config's dns section is left out of the isolated config: every probe goes
        // through probe-dns.
        assert_eq!(cfg["dns"]["servers"][0]["tag"], "probe-dns");
    }

    // Give the three single-node targets four seconds each, retaining the chain budget.
    #[test]
    fn only_requested_nodes_and_transitive_dependencies_are_started() {
        let config = json!({"outbounds":[
            {"tag":"auto","type":"urltest","outbounds":["a","b"]},
            {"tag":"a","type":"trojan","server":"a.invalid","detour":"select"},
            {"tag":"select","type":"selector","outbounds":["entry"]},
            {"tag":"entry","type":"socks","server":"entry.invalid","detour":"wg"},
            {"tag":"b","type":"trojan","server":"b.invalid"}
        ], "endpoints":[{"type":"wireguard","tag":"wg"},{"type":"wireguard","tag":"other"}]});
        let cfg = isolated_config(&config.to_string(), &[("a".into(), 12000)]).unwrap();
        let tags: Vec<_> = cfg["outbounds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["tag"].as_str().unwrap())
            .collect();
        assert_eq!(tags, ["a", "select", "entry"]);
        assert_eq!(cfg["endpoints"].as_array().unwrap().len(), 1);
        assert_eq!(cfg["endpoints"][0]["tag"], "wg");
        assert_eq!(cfg["route"]["final"], "a");
    }

    #[test]
    fn only_timeouts_are_reported_as_timeout() {
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let slow = format!("http://{}/", silent.local_addr().unwrap());
        let client = local_client();
        let probe = |urls: &[&str]| {
            measure_delay_any(
                &client,
                urls,
                Duration::from_millis(1300),
                Duration::from_millis(100),
            )
            .unwrap_err()
        };
        assert_eq!(probe(&[&slow]), "native.probeTimedOut");
        let rejected = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", rejected.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = rejected.accept().unwrap();
            let mut request = [0; 1024];
            stream.read(&mut request).unwrap();
            stream
                .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                .unwrap();
        });
        assert!(probe(&[&slow, &url]).contains("native.probeHttpStatus"));
        server.join().unwrap();
    }

    #[test]
    fn a_chain_budgets_for_every_hop() {
        let outbounds = json!([
            {"type":"trojan","tag":"entry","server":"a.example"},
            {"type":"vmess","tag":"exit","server":"b.example","detour":"entry"},
            {"type":"trojan","tag":"third","server":"c.example","detour":"exit"},
            {"type":"direct","tag":"direct"}
        ]);
        assert_eq!(hop_count(outbounds.as_array().unwrap(), "entry"), 1);
        assert_eq!(hop_count(outbounds.as_array().unwrap(), "exit"), 2);
        assert_eq!(hop_count(outbounds.as_array().unwrap(), "third"), 3);
        assert_eq!(hop_count(outbounds.as_array().unwrap(), "direct"), 1);
        // A detour loop is counted once instead of never ending.
        let looped = json!([
            {"type":"trojan","tag":"a","server":"a.example","detour":"b"},
            {"type":"trojan","tag":"b","server":"b.example","detour":"a"}
        ]);
        assert_eq!(hop_count(looped.as_array().unwrap(), "a"), 2);
        // A node in a batch gets seconds; a chain the user is waiting for gets a minute.
        assert_eq!(
            probe_budget(1),
            (Duration::from_secs(12), Duration::from_secs(2))
        );
        for hops in [2, 3, 8] {
            assert_eq!(
                probe_budget(hops),
                (Duration::from_secs(60), Duration::from_secs(10)),
                "{hops} hops"
            );
        }
    }

    // 通过真实内核连接本机的两个代理。目标域名不可解析，旁路直连不可能通过测试。
    #[test]
    #[ignore = "requires the desktop airport-core sidecar"]
    fn real_core_probes_a_full_local_batch_through_the_selected_outbound() {
        fn local_proxy(status: u16) -> (u16, std::thread::JoinHandle<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).unwrap();
            let server = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(15);
                while Instant::now() < deadline {
                    if let Ok((mut stream, _)) = listener.accept() {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(3)))
                            .unwrap();
                        let read_header = |stream: &mut TcpStream| {
                            let mut header = Vec::new();
                            while !header.ends_with(b"\r\n\r\n") {
                                let mut byte = [0];
                                stream.read_exact(&mut byte).unwrap();
                                header.push(byte[0]);
                            }
                            String::from_utf8(header).unwrap()
                        };
                        assert!(read_header(&mut stream).starts_with("CONNECT probe.invalid:80 "));
                        stream
                            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                            .unwrap();
                        for _ in 0..if status == 204 { 2 } else { 1 } {
                            assert!(read_header(&mut stream).starts_with("HEAD /generate_204 "));
                            write!(
                                stream,
                                "HTTP/1.1 {status} Test\r\nContent-Length: 0\r\n\r\n"
                            )
                            .unwrap();
                        }
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                panic!("probe did not reach the selected node");
            });
            (port, server)
        }

        let (blocked, first) = local_proxy(403);
        let (healthy, last) = local_proxy(204);
        let tags: Vec<_> = (0..96).map(|i| format!("node-{i}")).collect();
        let nodes:Vec<_>=tags.iter().enumerate().map(|(i,tag)|json!({
            "type":"http","tag":tag,"server":"127.0.0.1","server_port":if i==95 {healthy} else {blocked}
        })).collect();
        let session = begin(json!({"outbounds":nodes}).to_string(), tags.clone()).unwrap();
        let run = |tag: &str| {
            let port = target(&session, tag).unwrap().port;
            let client = reqwest::blocking::Client::builder()
                .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).unwrap())
                .build()
                .unwrap();
            measure_delay(
                &client,
                "http://probe.invalid/generate_204",
                Duration::from_secs(4),
                Duration::from_secs(1),
            )
        };
        let a = run(&tags[0]);
        let b = run(&tags[95]);
        end(&session);
        first.join().unwrap();
        last.join().unwrap();
        assert!(a.unwrap_err().contains("native.probeHttpStatus"));
        assert!(b.unwrap().warmed);
    }

    // Opt-in network integration test. Supply a private local sing-box profile;
    // output is aggregate timing only, never subscription credentials or node URLs.
    #[test]
    #[ignore = "requires AIRPORT_TEST_PROFILE and real network access"]
    fn real_subscription_batch() {
        let path = std::env::var("AIRPORT_TEST_PROFILE").expect("AIRPORT_TEST_PROFILE");
        let raw = std::fs::read_to_string(path).unwrap();
        let config: Value = serde_json::from_str(&raw).unwrap();
        let tags: Vec<String> = config["outbounds"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|node| node["server"].is_string())
            .map(|node| node["tag"].as_str().unwrap().into())
            .collect();
        let started = Instant::now();
        let session = begin(raw, tags.clone()).expect("start shared test core");
        let cursor = AtomicUsize::new(0);
        let passed = AtomicUsize::new(0);
        let first = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| loop {
                    let index = cursor.fetch_add(1, Ordering::SeqCst);
                    let Some(tag) = tags.get(index) else {
                        break;
                    };
                    if delay(session.clone(), tag.clone()).is_ok() {
                        passed.fetch_add(1, Ordering::SeqCst);
                    }
                    let _ = first.compare_exchange(
                        0,
                        started.elapsed().as_millis() as usize,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                });
            }
        });
        end(&session);
        assert!(SESSION.lock().unwrap().is_none());
        assert_eq!(ACTIVE.load(Ordering::SeqCst), 0);
        println!(
            "nodes={} passed={} first_result_ms={} total_ms={}",
            tags.len(),
            passed.load(Ordering::SeqCst),
            first.load(Ordering::SeqCst),
            started.elapsed().as_millis()
        );
        assert!(passed.load(Ordering::SeqCst) > 0, "no real node passed");
    }
}
