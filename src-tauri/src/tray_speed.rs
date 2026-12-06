//! Native traffic sampling keeps working when the webview is hidden.
use crate::{connection::Phase, tray, Core};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    net::TcpListener,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[derive(Clone, PartialEq)]
pub struct Endpoint {
    port: u16,
    secret: String,
}

impl Endpoint {
    pub(crate) fn blocking_request(
        &self,
        client: &reqwest::blocking::Client,
        method: reqwest::Method,
        path: &str,
    ) -> reqwest::blocking::RequestBuilder {
        client
            .request(method, format!("http://127.0.0.1:{}{path}", self.port))
            .bearer_auth(&self.secret)
    }
    pub(crate) fn request(
        &self,
        client: &reqwest::Client,
        method: reqwest::Method,
        path: &str,
    ) -> reqwest::RequestBuilder {
        client
            .request(method, format!("http://127.0.0.1:{}{path}", self.port))
            .bearer_auth(&self.secret)
    }
    pub fn new() -> Result<Self, String> {
        let socket =
            TcpListener::bind("127.0.0.1:0").map_err(|_| "native.trafficEndpointUnavailable")?;
        let port = socket
            .local_addr()
            .map_err(|_| "native.trafficPortUnreadable")?
            .port();
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| "native.trafficSecretFailed")?;
        Ok(Self {
            port,
            secret: bytes.iter().map(|b| format!("{b:02x}")).collect(),
        })
    }

    pub fn configure(&self, config: &mut serde_json::Value) {
        // Connection monitoring needs process identity before any app policy exists.
        // Process search is supported by sing-box on macOS, Windows and Linux.
        if !config["route"].is_object() {
            config["route"] = serde_json::json!({});
        }
        config["route"]["find_process"] = true.into();
        // Never trust an imported controller address or secret. Credentials stay
        // in Rust and the private runtime config; they are not sent to the UI.
        config["experimental"] = serde_json::json!({"clash_api": {
            "external_controller": format!("127.0.0.1:{}", self.port), "secret": self.secret
        }});
    }
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Debug)]
pub struct Speed {
    pub up: u64,
    pub down: u64,
}
impl Speed {
    pub fn label(self) -> String {
        format!("↑ {}  ↓ {}", rate(self.up), rate(self.down))
    }
}
fn rate(bytes: u64) -> String {
    let mut value = bytes as f64;
    let mut unit = "B/s";
    for next in ["KB/s", "MB/s", "GB/s", "TB/s"] {
        if value < 1024.0 {
            break;
        }
        value /= 1024.0;
        unit = next;
    }
    if unit == "B/s" {
        format!("{value:.0} {unit}")
    } else {
        format!("{value:.1} {unit}")
    }
}

#[derive(Default)]
struct Frames {
    pending: Vec<u8>,
}
impl Frames {
    fn push(&mut self, bytes: &[u8]) -> Result<Vec<Speed>, ()> {
        if self.pending.len() + bytes.len() > 8192 {
            return Err(());
        }
        self.pending.extend_from_slice(bytes);
        let mut samples = Vec::new();
        while let Some(end) = self.pending.iter().position(|b| *b == b'\n') {
            samples.push(serde_json::from_slice::<Speed>(&self.pending[..end]).map_err(|_| ())?);
            self.pending.drain(..=end);
        }
        Ok(samples)
    }
}

// One /traffic stream feeds both the tray and overview, even while the window is hidden.
#[derive(Default)]
pub struct TrafficState {
    pub(crate) endpoint: Option<Endpoint>,
    session: u64,
    latest: Option<(Speed, Instant)>,
    history: VecDeque<(Speed, Instant)>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficPoint {
    age_ms: u64,
    up: u64,
    down: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficSnapshot {
    session: u64,
    running: bool,
    upload_speed: u64,
    download_speed: u64,
    history: Vec<TrafficPoint>,
}
impl TrafficState {
    fn switch(&mut self, endpoint: Option<Endpoint>) {
        if self.endpoint == endpoint {
            return;
        }
        self.endpoint = endpoint;
        self.session = self.session.wrapping_add(1);
        self.latest = None;
        self.history.clear();
    }
    fn accept(&mut self, speed: Speed, now: Instant) {
        self.latest = Some((speed, now));
        self.history.push_back((speed, now));
        while self
            .history
            .front()
            .is_some_and(|(_, at)| now.duration_since(*at) >= Duration::from_secs(60))
            || self.history.len() > 120
        {
            self.history.pop_front();
        }
    }
    fn accept_frames(&mut self, speeds: Vec<Speed>, now: Instant) {
        // sing-box emits once per second. A socket read can contain multiple frames;
        // preserve their cadence rather than collapsing every point into the newest second.
        let count = speeds.len();
        for (index, speed) in speeds.into_iter().enumerate() {
            let age = Duration::from_secs((count - index - 1) as u64);
            self.accept(speed, now.checked_sub(age).unwrap_or(now));
        }
    }
    fn speed(&self, now: Instant) -> Option<Speed> {
        if self.endpoint.is_none() {
            return Some(Speed::default());
        }
        self.latest
            .filter(|(_, at)| now.duration_since(*at) < Duration::from_secs(3))
            .map(|(speed, _)| speed)
    }
    pub(crate) fn snapshot(&self, now: Instant) -> TrafficSnapshot {
        let speed = self.speed(now).unwrap_or_default();
        TrafficSnapshot {
            session: self.session,
            running: self.endpoint.is_some(),
            upload_speed: speed.up,
            download_speed: speed.down,
            history: self
                .history
                .iter()
                .filter_map(|(speed, at)| {
                    let age = now.duration_since(*at);
                    (age < Duration::from_secs(60)).then_some(TrafficPoint {
                        age_ms: age.as_millis() as u64,
                        up: speed.up,
                        down: speed.down,
                    })
                })
                .collect(),
        }
    }
}
type Sample = Arc<Mutex<TrafficState>>;
async fn consume(endpoint: Endpoint, sample: Sample, logs: Arc<Mutex<Vec<String>>>) {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .read_timeout(Duration::from_secs(3))
        .build()
    else {
        return;
    };
    // A dead stream means no live rates anywhere (overview, tray, speed window). Report the
    // first failure per session to the activity log instead of retrying in silence forever.
    let mut reported = false;
    loop {
        let result = endpoint
            .request(&client, reqwest::Method::GET, "/traffic")
            .send()
            .await;
        match result.and_then(reqwest::Response::error_for_status) {
            Ok(mut response) => {
                let mut frames = Frames::default();
                while let Ok(Some(bytes)) = response.chunk().await {
                    match frames.push(&bytes) {
                        Ok(speeds) => {
                            let now = Instant::now();
                            let mut state = sample.lock().unwrap();
                            state.accept_frames(speeds, now);
                        }
                        Err(()) => break,
                    }
                }
            }
            Err(error) => {
                if !reported {
                    reported = true;
                    crate::remember(
                        &logs,
                        &crate::message::msg(
                            "log.trafficStreamFailed",
                            &[("error", crate::message::text(error.to_string()))],
                        ),
                    );
                }
            }
        }
        sample.lock().unwrap().latest = None;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

pub fn start(app: AppHandle, core: Arc<Mutex<Core>>) {
    let sample: Sample = Arc::default();
    app.manage(sample.clone());
    let logs = core.lock().expect("fresh core lock").logs.clone();
    tauri::async_runtime::spawn(async move {
        let mut active = None;
        let mut task: Option<tauri::async_runtime::JoinHandle<()>> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let controls = app.state::<tray::Controls>();
            let enabled = controls.speed_enabled();
            let endpoint = match core.try_lock() {
                Ok(state) => (state.phase == Phase::Connected && state.child.is_some())
                    .then(|| state.traffic_endpoint.clone())
                    .flatten(),
                // Contention is not a disconnect; keep the current session and history.
                Err(_) => continue,
            };
            if active != endpoint {
                if let Some(previous) = task.take() {
                    previous.abort();
                    let _ = previous.await;
                }
                sample.lock().unwrap().switch(endpoint.clone());
                active = endpoint.clone();
                if let Some(endpoint) = endpoint {
                    task = Some(tauri::async_runtime::spawn(consume(
                        endpoint,
                        sample.clone(),
                        logs.clone(),
                    )));
                }
            }
            let speed = sample.lock().unwrap().speed(Instant::now());
            // UI calls must happen without the core mutex: connecting and exiting
            // may hold it while doing IO. Updates are deduplicated in the tray.
            let _ = controls.render_speed(&app, enabled, speed);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn formats_rates_without_confusing_bytes_and_bits() {
        assert_eq!(Speed::default().label(), "↑ 0 B/s  ↓ 0 B/s");
        assert_eq!(rate(1536), "1.5 KB/s");
        assert_eq!(rate(1048576), "1.0 MB/s");
    }
    #[test]
    fn handles_split_and_coalesced_frames_and_rejects_invalid_input() {
        let mut frames = Frames::default();
        assert_eq!(frames.push(br#"{"up":123,"down":"#), Ok(vec![]));
        assert_eq!(
            frames.push(b"456}\n{\"up\":7,\"down\":8}\n"),
            Ok(vec![Speed { up: 123, down: 456 }, Speed { up: 7, down: 8 }])
        );
        assert!(frames.push(b"{\"up\":-1,\"down\":0}\n").is_err());
        assert!(Frames::default().push(&vec![b'x'; 8193]).is_err());
        assert!(Frames::default().push(b"{}\n").is_err());
    }
    #[test]
    fn coalesced_samples_keep_separate_seconds() {
        let mut state = TrafficState::default();
        state.switch(Some(Endpoint::new().unwrap()));
        let now = Instant::now();
        state.accept_frames(
            vec![Speed { up: 1, down: 100 }, Speed { up: 2, down: 200 }],
            now,
        );
        let snapshot = state.snapshot(now);
        assert_eq!(snapshot.history[0].age_ms, 1000);
        assert_eq!(snapshot.history[1].age_ms, 0);
        assert_eq!(snapshot.download_speed, 200);
    }
    #[test]
    fn native_rates_survive_without_connections_and_expire_by_time() {
        let mut state = TrafficState::default();
        state.switch(Some(Endpoint::new().unwrap()));
        let now = Instant::now();
        state.accept(
            Speed {
                up: 123,
                down: 1_048_576,
            },
            now,
        );
        let snapshot = state.snapshot(now + Duration::from_secs(1));
        assert_eq!(snapshot.download_speed, 1_048_576);
        assert_eq!(snapshot.history[0].age_ms, 1000);
        assert_eq!(
            state.snapshot(now + Duration::from_secs(3)).download_speed,
            0
        );
        assert_eq!(
            state.snapshot(now + Duration::from_secs(59)).history.len(),
            1
        );
        assert!(state
            .snapshot(now + Duration::from_secs(60))
            .history
            .is_empty());
        state.accept(Speed { up: 4, down: 5 }, now + Duration::from_secs(61));
        assert_eq!(state.history.len(), 1);
        state.switch(Some(Endpoint::new().unwrap()));
        assert!(state.history.is_empty());
        assert_eq!(state.snapshot(now + Duration::from_secs(62)).session, 2);
        state.switch(None);
        assert!(!state.snapshot(now + Duration::from_secs(62)).running);
        assert_eq!(state.speed(now), Some(Speed::default()));
    }
    #[test]
    fn controller_is_private_and_rotates_credentials() {
        let a = Endpoint::new().unwrap();
        let b = Endpoint::new().unwrap();
        assert_ne!(a.secret, b.secret);
        assert_eq!(a.secret.len(), 64);
        let mut config = serde_json::json!({"experimental":{"clash_api":{"external_controller":"0.0.0.0:9090","secret":"imported"}}});
        a.configure(&mut config);
        assert_eq!(config["route"]["find_process"], true);
        config["route"]["find_process"] = false.into();
        config["route"]["final"] = "select".into();
        a.configure(&mut config);
        assert_eq!(config["route"]["find_process"], true);
        assert_eq!(config["route"]["final"], "select");
        assert!(config["experimental"]["clash_api"]["external_controller"]
            .as_str()
            .unwrap()
            .starts_with("127.0.0.1:"));
        assert_eq!(config["experimental"]["clash_api"]["secret"], a.secret);
    }
}
