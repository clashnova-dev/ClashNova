//! The LocalSend v2 compatible transport: the receiver's HTTP service and the sender's client.
//!
//! For now this is cleartext HTTP (`protocol = http`). TLS (a rustls self-signed certificate
//! with a TOFU fingerprint), device discovery and the progress and approval events arrive in
//! later iterations (sections 4, 5 and 7 of docs/desktop/局域网文件传输设计.md).
//!
//! Already in place: the prepare-upload session negotiation, chunked streaming receive, the
//! SHA-256 check, the atomic rename of the temporary file, and the file-name validation that
//! stops directory traversal.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use axum::body::Body;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use serde::Deserialize;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::{LanError, Result};
use crate::protocol::{
    DeviceInfo, FileDto, PrepareUploadRequest, PrepareUploadResponse, API_PREFIX,
};
use crate::security::resolve_within;
use crate::transfer::{
    Direction, TransferSink, TransferState, TransferTask, TransferUpdate, PART_SUFFIX,
};

/// How the receiver disposes of one prepare-upload (LAN-003/007).
pub enum AcceptDecision {
    Accept { save_dir: PathBuf },
    Reject,
}

/// The policy that authorises a receive. `decide` may wait asynchronously, which is what the
/// UI approval (WAITING_APPROVAL) does.
#[async_trait]
pub trait AcceptPolicy: Send + Sync {
    async fn decide(
        &self,
        session_id: &str,
        sender: &DeviceInfo,
        files: &HashMap<String, FileDto>,
    ) -> AcceptDecision;

    /// Approval of a pairing request (the explicit pairing of LAN-007). Unsupported by default;
    /// an interactive implementation asks the user, and on acceptance records the peer as trusted,
    /// because pairing is trust.
    async fn decide_pair(&self, _sender: &DeviceInfo) -> bool {
        false
    }

    /// Authorises a config-sync pull: when a peer asks to pull this machine's config the user is
    /// asked, and acceptance returns the config payload as `Some`. A refusal or a timeout returns
    /// `None`, which is also the default, because this is unsupported unless implemented.
    async fn decide_sync(&self, _sender: &DeviceInfo) -> Option<String> {
        None
    }
}

/// The explicit pairing endpoint. Our own extension, outside the LocalSend spec.
pub const PAIR_PATH: &str = "/api/clashnova/v1/pair";

/// Accepts everything into one fixed directory. For tests and controlled setups only.
pub struct AcceptAll {
    pub save_dir: PathBuf,
}
#[async_trait]
impl AcceptPolicy for AcceptAll {
    async fn decide(
        &self,
        _id: &str,
        _s: &DeviceInfo,
        _f: &HashMap<String, FileDto>,
    ) -> AcceptDecision {
        AcceptDecision::Accept {
            save_dir: self.save_dir.clone(),
        }
    }
}

/// Refuses everything. This is the safe default: until the approval flow is wired up, a running
/// service writes no file at all.
pub struct RejectAll;
#[async_trait]
impl AcceptPolicy for RejectAll {
    async fn decide(
        &self,
        _id: &str,
        _s: &DeviceInfo,
        _f: &HashMap<String, FileDto>,
    ) -> AcceptDecision {
        AcceptDecision::Reject
    }
}

/// A peer as discovered: the IP comes from where the connection came from, the port from its
/// own DeviceInfo.
pub struct Discovered {
    pub info: DeviceInfo,
    pub addr: SocketAddr,
}

/// The discovery channel: the receiver pushes the peers it has seen up to the registry.
pub type DiscoverySink = tokio::sync::mpsc::UnboundedSender<Discovered>;

/// The cancellation registry, task_id to cancellation token, shared by both ends.
pub type CancelRegistry = Arc<Mutex<HashMap<String, tokio_util::sync::CancellationToken>>>;

/// Builds an empty cancellation registry.
pub fn cancel_registry() -> CancelRegistry {
    Arc::new(Mutex::new(HashMap::new()))
}

/// The endpoint that reports the resume offset. Our own extension, outside the LocalSend spec:
/// a standard LocalSend client never calls it.
const RESUME_OFFSET_PATH: &str = "/api/clashnova/v1/upload-offset";

/// The upload reply: how many bytes the receiver has on disk, which is what the resume offset
/// is negotiated from.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadAck {
    received: u64,
}

struct PendingFile {
    token: String,
    dto: FileDto,
    /// A stable task id: every resumed upload of the same file shares it, so they count as one
    /// task.
    task_id: String,
}

struct Session {
    save_dir: PathBuf,
    files: HashMap<String, PendingFile>,
    peer_alias: String,
    peer_fingerprint: String,
}

#[derive(Clone)]
struct AppState {
    policy: Arc<dyn AcceptPolicy>,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    local: Arc<DeviceInfo>,
    discovered: Option<DiscoverySink>,
    transfers: Option<TransferSink>,
    texts: Option<Arc<crate::messages::TextInbox>>,
    cancels: CancelRegistry,
}

/// A running receiver. Call [`shutdown`](Receiver::shutdown) before dropping it.
pub struct Receiver {
    addr: SocketAddr,
    handle: axum_server::Handle,
    join: tokio::task::JoinHandle<()>,
}

impl Receiver {
    /// Starts the receiver on `bind` over cleartext HTTP. Port 0 lets the system pick one.
    pub async fn start(
        bind: SocketAddr,
        policy: Arc<dyn AcceptPolicy>,
        local: DeviceInfo,
        discovered: Option<DiscoverySink>,
        transfers: Option<TransferSink>,
    ) -> Result<Self> {
        Self::start_with_messages(
            bind,
            policy,
            local,
            discovered,
            transfers,
            None,
            None,
            cancel_registry(),
        )
        .await
    }
    pub async fn start_with_messages(
        bind: SocketAddr,
        policy: Arc<dyn AcceptPolicy>,
        local: DeviceInfo,
        discovered: Option<DiscoverySink>,
        transfers: Option<TransferSink>,
        texts: Option<Arc<crate::messages::TextInbox>>,
        tls: Option<axum_server::tls_rustls::RustlsConfig>,
        cancels: CancelRegistry,
    ) -> Result<Self> {
        let state = AppState {
            policy,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            local: Arc::new(local),
            discovered,
            transfers,
            texts,
            cancels,
        };
        let app = Router::new()
            .route(
                crate::messages::TEXT_PATH,
                post(receive_text).layer(DefaultBodyLimit::max(512 * 1024)),
            )
            .route(
                &format!("{API_PREFIX}/prepare-upload"),
                post(prepare_upload),
            )
            .route(
                &format!("{API_PREFIX}/upload"),
                post(upload).layer(DefaultBodyLimit::disable()),
            )
            .route(RESUME_OFFSET_PATH, post(upload_offset))
            .route(&format!("{API_PREFIX}/cancel"), post(cancel))
            .route(&format!("{API_PREFIX}/register"), post(register))
            .route(PAIR_PATH, post(pair))
            .route(crate::messages::SYNC_PATH, post(receive_sync))
            .route(&format!("{API_PREFIX}/info"), get(info))
            .with_state(state);

        let handle = axum_server::Handle::new();
        let service = app.into_make_service_with_connect_info::<SocketAddr>();
        let srv_handle = handle.clone();
        let join = tokio::spawn(async move {
            let result = match tls {
                Some(config) => {
                    // Required mTLS: once the custom acceptor has finished the handshake it puts
                    // the verified client certificate's fingerprint into the request.
                    axum_server::bind(bind)
                        .handle(srv_handle)
                        .acceptor(crate::tls::PeerCertAcceptor::new(config))
                        .serve(service)
                        .await
                }
                None => {
                    axum_server::bind(bind)
                        .handle(srv_handle)
                        .serve(service)
                        .await
                }
            };
            if let Err(err) = result {
                log::warn!("LAN 接收端退出: {err}");
            }
        });
        // Wait for the address it actually bound, since port 0 is assigned by the system.
        let addr = tokio::time::timeout(Duration::from_secs(5), handle.listening())
            .await
            .ok()
            .flatten()
            .ok_or_else(|| LanError::Config("LAN 接收端未能绑定监听地址".to_string()))?;
        Ok(Self { addr, handle, join })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    /// Stops the service and waits for the background task to finish.
    pub async fn shutdown(self) {
        self.handle.graceful_shutdown(Some(Duration::from_secs(1)));
        let _ = self.join.await;
    }
}

/// Notes a peer on the discovery channel, ignoring an anonymous one that carries no fingerprint.
fn note_peer(state: &AppState, info: &DeviceInfo, ip: IpAddr) {
    if info.fingerprint.is_empty() {
        return;
    }
    if let Some(sink) = &state.discovered {
        let port = info.port.unwrap_or(crate::protocol::DEFAULT_PORT);
        let _ = sink.send(Discovered {
            info: info.clone(),
            addr: SocketAddr::new(ip, port),
        });
    }
}

/// Takes the peer fingerprint the mTLS handshake verified out of the request extensions
/// ([`crate::tls::PeerFingerprint`]). Without mTLS, or when the peer presented no certificate,
/// it is `None`: anonymous, and granted no trust whatsoever.
struct VerifiedPeer(Option<String>);

#[async_trait]
impl<St: Send + Sync> axum::extract::FromRequestParts<St> for VerifiedPeer {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        _state: &St,
    ) -> std::result::Result<Self, Self::Rejection> {
        Ok(VerifiedPeer(
            parts
                .extensions
                .get::<crate::tls::PeerFingerprint>()
                .map(|p| p.0.clone()),
        ))
    }
}

/// Overwrites the fingerprint a peer reports about itself with the one the TLS handshake
/// verified. With no verified fingerprint, an anonymous peer, it is cleared instead, so the peer
/// neither matches `is_trusted` nor gets recorded by `note_peer`.
fn with_verified_fp(mut info: DeviceInfo, verified: Option<String>) -> DeviceInfo {
    info.fingerprint = verified.unwrap_or_default();
    info
}

/// GET /info: returns this machine's device details, for debugging and manual discovery.
async fn info(State(state): State<AppState>) -> Json<DeviceInfo> {
    Json((*state.local).clone())
}

/// POST /pair: a peer starts a pairing. The user here is asked, and on acceptance the two record
/// each other as trusted and this machine's details go back.
async fn pair(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    VerifiedPeer(peer_fp): VerifiedPeer,
    Json(info): Json<DeviceInfo>,
) -> Response {
    // The mTLS-verified certificate fingerprint is what counts. Anonymous means an empty
    // fingerprint, which is refused just below.
    let info = with_verified_fp(info, peer_fp);
    if info.fingerprint.is_empty() || info.fingerprint.len() > 256 || info.alias.len() > 256 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    note_peer(&state, &info, peer.ip());
    if state.policy.decide_pair(&info).await {
        Json((*state.local).clone()).into_response()
    } else {
        StatusCode::FORBIDDEN.into_response()
    }
}

/// POST /sync: a peer asks to pull this machine's config. The mTLS-verified fingerprint is what
/// counts, and the user is asked: acceptance returns the config payload with 200, a refusal or a
/// timeout gives 403. Nothing is written to the trust table, so no pairing is needed.
async fn receive_sync(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    VerifiedPeer(peer_fp): VerifiedPeer,
    Json(req): Json<crate::messages::SyncRequest>,
) -> Response {
    let info = with_verified_fp(req.info, peer_fp);
    if info.fingerprint.is_empty() || info.fingerprint.len() > 256 || info.alias.len() > 256 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    note_peer(&state, &info, peer.ip());
    match state.policy.decide_sync(&info).await {
        Some(payload) => Json(crate::messages::SyncResponse { payload }).into_response(),
        None => StatusCode::FORBIDDEN.into_response(),
    }
}

/// POST /register: a peer registers its own device details. They are recorded and this machine's
/// details go back.
async fn register(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    VerifiedPeer(peer_fp): VerifiedPeer,
    Json(info): Json<DeviceInfo>,
) -> Json<DeviceInfo> {
    let info = with_verified_fp(info, peer_fp);
    note_peer(&state, &info, peer.ip());
    Json((*state.local).clone())
}

async fn receive_text(
    State(state): State<AppState>,
    VerifiedPeer(peer_fp): VerifiedPeer,
    Json(mut request): Json<crate::messages::TextRequest>,
) -> StatusCode {
    match state.texts {
        Some(inbox) => {
            // Trust for a text message rests on the verified fingerprint too, never on what the
            // request body claims.
            request.info = with_verified_fp(request.info, peer_fp);
            inbox.receive(request).await
        }
        None => StatusCode::NOT_FOUND,
    }
}

async fn prepare_upload(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    VerifiedPeer(peer_fp): VerifiedPeer,
    Json(req): Json<PrepareUploadRequest>,
) -> Response {
    let PrepareUploadRequest {
        info,
        files: req_files,
    } = req;
    // The sender's identity is the mTLS-verified certificate fingerprint, not the
    // info.fingerprint the request body reports about itself.
    let info = with_verified_fp(info, peer_fp);
    if req_files
        .values()
        .any(|f| f.file_type == crate::messages::TEXT_TYPE)
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    note_peer(&state, &info, peer.ip());
    let session_id = Uuid::new_v4().to_string();
    match state.policy.decide(&session_id, &info, &req_files).await {
        AcceptDecision::Reject => StatusCode::FORBIDDEN.into_response(),
        AcceptDecision::Accept { save_dir } => {
            let mut files = HashMap::new();
            let mut resp_files = HashMap::new();
            for (file_id, dto) in req_files {
                // Validate the file name against directory traversal; an illegal one fails the
                // whole session.
                if resolve_within(&save_dir, &dto.file_name).is_err() {
                    return StatusCode::BAD_REQUEST.into_response();
                }
                let token = Uuid::new_v4().to_string();
                resp_files.insert(file_id.clone(), token.clone());
                files.insert(
                    file_id,
                    PendingFile {
                        token,
                        dto,
                        task_id: Uuid::new_v4().to_string(),
                    },
                );
            }
            state.sessions.lock().expect("sessions lock").insert(
                session_id.clone(),
                Session {
                    save_dir,
                    files,
                    peer_alias: info.alias.clone(),
                    peer_fingerprint: info.fingerprint.clone(),
                },
            );
            Json(PrepareUploadResponse {
                session_id,
                files: resp_files,
            })
            .into_response()
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadParams {
    session_id: String,
    file_id: String,
    token: String,
    /// Append from this offset, which is how a transfer resumes. It defaults to 0, a whole-file
    /// upload, which is what LocalSend expects.
    #[serde(default)]
    offset: Option<u64>,
}

async fn upload(
    State(state): State<AppState>,
    Query(params): Query<UploadParams>,
    body: Body,
) -> Response {
    // Check the session and the token, then take the path, the expected hash and size and the
    // task details. The lock is held inside this block and nowhere else.
    let (final_path, temp_path, expected_sha, expected_size, task) = {
        let sessions = state.sessions.lock().expect("sessions lock");
        let Some(session) = sessions.get(&params.session_id) else {
            return StatusCode::CONFLICT.into_response();
        };
        let Some(pending) = session.files.get(&params.file_id) else {
            return StatusCode::FORBIDDEN.into_response();
        };
        if pending.token != params.token {
            return StatusCode::FORBIDDEN.into_response();
        }
        let final_path = match resolve_within(&session.save_dir, &pending.dto.file_name) {
            Ok(p) => p,
            Err(_) => return StatusCode::BAD_REQUEST.into_response(),
        };
        let mut temp = final_path.clone().into_os_string();
        temp.push(PART_SUFFIX);
        let task = TransferTask {
            id: pending.task_id.clone(),
            direction: Direction::Receive,
            peer_alias: session.peer_alias.clone(),
            peer_fingerprint: session.peer_fingerprint.clone(),
            file_name: pending.dto.file_name.clone(),
            size: pending.dto.size,
            state: TransferState::Transferring,
            save_path: None,
        };
        (
            final_path,
            PathBuf::from(temp),
            pending.dto.sha256.clone(),
            pending.dto.size,
            task,
        )
    };

    // The bytes on disk are the temporary file's size, and the request's offset has to match it;
    // otherwise the sender is told to ask again.
    let current = tokio::fs::metadata(&temp_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    if params.offset.unwrap_or(0) != current {
        return (StatusCode::CONFLICT, Json(UploadAck { received: current })).into_response();
    }

    // The stable task's cancellation token, shared across the calls that resume it.
    let token = state
        .cancels
        .lock()
        .expect("cancels lock")
        .entry(task.id.clone())
        .or_insert_with(tokio_util::sync::CancellationToken::new)
        .clone();
    // Announce that the task started, on the first chunk.
    if current == 0 {
        if let Some(sink) = &state.transfers {
            let _ = sink.send(TransferUpdate::Started(task.clone()));
        }
    }

    let mut reporter =
        ProgressReporter::new(state.transfers.clone(), task.id.clone(), expected_size);
    let result = receive_append(
        body,
        &temp_path,
        current,
        expected_size,
        &mut reporter,
        &token,
    )
    .await;

    match result {
        Ok(total) if total >= expected_size => {
            // Everything arrived: check the whole file's SHA-256, then rename atomically.
            let finalize = finalize_file(&temp_path, &final_path, expected_sha.as_deref()).await;
            finish_session_file(&state, &params.session_id, &params.file_id);
            state.cancels.lock().expect("cancels lock").remove(&task.id);
            let (final_state, status) = match &finalize {
                Ok(()) => (TransferState::Completed, StatusCode::OK),
                Err(LanError::ChecksumMismatch { .. }) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    (TransferState::Failed, StatusCode::UNPROCESSABLE_ENTITY)
                }
                Err(_) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    (TransferState::Failed, StatusCode::INTERNAL_SERVER_ERROR)
                }
            };
            if let Some(sink) = &state.transfers {
                let mut finished = task.clone();
                finished.state = final_state;
                if final_state == TransferState::Completed {
                    finished.save_path = Some(final_path.to_string_lossy().into_owned());
                }
                let _ = sink.send(TransferUpdate::Finished(finished));
            }
            (status, Json(UploadAck { received: total })).into_response()
        }
        Ok(total) => {
            // Partly done because the sender stopped early: keep the temporary file and the
            // session, and wait for the resume.
            (StatusCode::OK, Json(UploadAck { received: total })).into_response()
        }
        Err(LanError::Canceled) => {
            let _ = tokio::fs::remove_file(&temp_path).await;
            finish_session_file(&state, &params.session_id, &params.file_id);
            state.cancels.lock().expect("cancels lock").remove(&task.id);
            if let Some(sink) = &state.transfers {
                let mut finished = task.clone();
                finished.state = TransferState::Canceled;
                let _ = sink.send(TransferUpdate::Finished(finished));
            }
            StatusCode::CONFLICT.into_response()
        }
        Err(_) => {
            // The network dropped: keep the temporary file and the session so it can resume.
            // Nothing is deleted and no end is reported, which leaves the sender free to retry.
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// Removes a finished file - completed, cancelled or failed - from the session, and deletes the
/// session once it is empty.
fn finish_session_file(state: &AppState, session_id: &str, file_id: &str) {
    let mut sessions = state.sessions.lock().expect("sessions lock");
    if let Some(session) = sessions.get_mut(session_id) {
        session.files.remove(file_id);
        if session.files.is_empty() {
            sessions.remove(session_id);
        }
    }
}

/// `POST /upload-offset`: returns how many bytes of that file are on disk, which is what the
/// sender negotiates its resume offset from.
async fn upload_offset(
    State(state): State<AppState>,
    Query(params): Query<UploadParams>,
) -> Response {
    let temp_path = {
        let sessions = state.sessions.lock().expect("sessions lock");
        let Some(session) = sessions.get(&params.session_id) else {
            return StatusCode::CONFLICT.into_response();
        };
        let Some(pending) = session.files.get(&params.file_id) else {
            return StatusCode::FORBIDDEN.into_response();
        };
        if pending.token != params.token {
            return StatusCode::FORBIDDEN.into_response();
        }
        let Ok(final_path) = resolve_within(&session.save_dir, &pending.dto.file_name) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let mut temp = final_path.into_os_string();
        temp.push(PART_SUFFIX);
        PathBuf::from(temp)
    };
    let received = tokio::fs::metadata(&temp_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    Json(UploadAck { received }).into_response()
}

/// Throttles the progress reports to one per 200ms, plus one on completion.
struct ProgressReporter {
    sink: Option<TransferSink>,
    task_id: String,
    total: u64,
    last: Instant,
}

impl ProgressReporter {
    fn new(sink: Option<TransferSink>, task_id: String, total: u64) -> Self {
        Self {
            sink,
            task_id,
            total,
            last: Instant::now(),
        }
    }

    fn report(&mut self, done: u64) {
        let Some(sink) = &self.sink else {
            return;
        };
        let now = Instant::now();
        if done >= self.total || now.duration_since(self.last) >= Duration::from_millis(200) {
            self.last = now;
            let _ = sink.send(TransferUpdate::Progress {
                task_id: self.task_id.clone(),
                bytes_done: done,
                bytes_total: self.total,
            });
        }
    }
}

/// Appends the body to the temporary file in chunks from `start_offset` and returns the new
/// total. It neither hashes nor renames - [`finalize_file`] does that - so a resumed transfer can
/// append more than once.
async fn receive_append(
    body: Body,
    temp_path: &Path,
    start_offset: u64,
    expected_size: u64,
    reporter: &mut ProgressReporter,
    token: &tokio_util::sync::CancellationToken,
) -> Result<u64> {
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(temp_path)
        .await?;
    let mut stream = body.into_data_stream();
    let mut total = start_offset;
    loop {
        let next = tokio::select! {
            _ = token.cancelled() => return Err(LanError::Canceled),
            chunk = stream.next() => chunk,
        };
        let Some(chunk) = next else {
            break;
        };
        let chunk = chunk.map_err(|e| LanError::Protocol(e.to_string()))?;
        file.write_all(&chunk).await?;
        total += chunk.len() as u64;
        reporter.report(total);
        if total >= expected_size {
            break;
        }
    }
    file.flush().await?;
    Ok(total)
}

/// Once everything has arrived, re-reads the file as a stream to check its SHA-256 and, if it
/// matches, renames it onto the target atomically.
async fn finalize_file(temp_path: &Path, final_path: &Path, expected: Option<&str>) -> Result<()> {
    if let Some(expected) = expected {
        let actual = crate::checksum::sha256_file(temp_path).await?;
        if actual != expected {
            return Err(LanError::ChecksumMismatch {
                expected: expected.to_string(),
                actual,
            });
        }
    }
    tokio::fs::rename(temp_path, final_path).await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelParams {
    session_id: String,
}

async fn cancel(State(state): State<AppState>, Query(params): Query<CancelParams>) -> StatusCode {
    state
        .sessions
        .lock()
        .expect("sessions lock")
        .remove(&params.session_id);
    StatusCode::OK
}

/// Sends one file to `base_url` (`https://host:port`, say), prepare-upload then upload.
/// Over https the peer's certificate is pinned by `expected_fingerprint`.
pub async fn send_file(
    base_url: &str,
    sender: &DeviceInfo,
    path: &Path,
    expected_fingerprint: Option<String>,
    identity: Option<&crate::tls::Identity>,
) -> Result<()> {
    send_file_with_progress(base_url, sender, path, expected_fingerprint, None, identity).await
}

struct ProgressMonitor(tokio::task::JoinHandle<()>);
impl Drop for ProgressMonitor {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Sender progress comes from the receiver's committed file offset, never a simulated timer.
pub async fn send_file_with_progress(
    base_url: &str,
    sender: &DeviceInfo,
    path: &Path,
    expected_fingerprint: Option<String>,
    progress: Option<(TransferSink, String)>,
    identity: Option<&crate::tls::Identity>,
) -> Result<()> {
    let meta = tokio::fs::metadata(path).await?;
    let size = meta.len();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| LanError::InvalidPath(path.display().to_string()))?
        .to_string();
    let sha = crate::checksum::sha256_file(path).await?;
    let file_id = Uuid::new_v4().to_string();

    let dto = FileDto {
        id: file_id.clone(),
        file_name,
        size,
        file_type: "application/octet-stream".to_string(),
        sha256: Some(sha),
        preview: None,
        metadata: None,
    };
    let mut files = HashMap::new();
    files.insert(file_id.clone(), dto);
    let req = PrepareUploadRequest {
        info: sender.clone(),
        files,
    };

    let client = crate::tls::client(
        base_url.starts_with("https"),
        expected_fingerprint,
        identity,
    )?;
    let prepared: PrepareUploadResponse = client
        .post(format!("{base_url}{API_PREFIX}/prepare-upload"))
        .json(&req)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let token = prepared
        .files
        .get(&file_id)
        .ok_or_else(|| LanError::Protocol("接收端未返回该文件的上传 token".to_string()))?
        .clone();

    let session_id = prepared.session_id;
    let _monitor = progress.as_ref().map(|(sink, task)| {
        let sink = sink.clone();
        let task = task.clone();
        let client = client.clone();
        let base = base_url.to_owned();
        let sid = session_id.clone();
        let fid = file_id.clone();
        let token = token.clone();
        ProgressMonitor(tokio::spawn(async move {
            let mut ticks = tokio::time::interval(Duration::from_millis(250));
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut reporter = ProgressReporter::new(Some(sink), task, size);
            loop {
                ticks.tick().await;
                if let Ok(Ok(done)) = tokio::time::timeout(
                    Duration::from_millis(800),
                    upload_offset_query(&client, &base, &sid, &fid, &token),
                )
                .await
                {
                    reporter.report(done.min(size));
                }
            }
        }))
    });

    // Resuming: each round asks the receiver how many bytes it has and sends on from there,
    // for a handful of retries at most.
    const MAX_ATTEMPTS: u32 = 6;
    let mut attempt: u32 = 0;
    loop {
        let offset = upload_offset_query(&client, base_url, &session_id, &file_id, &token)
            .await
            .unwrap_or(0);
        if size > 0 && offset >= size {
            break;
        }
        let result = upload_range(
            &client,
            base_url,
            &session_id,
            &file_id,
            &token,
            offset,
            path,
        )
        .await;
        match result {
            Ok(received) if received >= size => break,
            _ => {
                attempt += 1;
                if attempt >= MAX_ATTEMPTS {
                    return match result {
                        Err(e) => Err(e),
                        Ok(_) => Err(LanError::Protocol("续传多次仍未完成".to_string())),
                    };
                }
                tokio::time::sleep(Duration::from_millis(150 * attempt as u64)).await;
            }
        }
    }
    if let Some((sink, task_id)) = progress {
        let _ = sink.send(TransferUpdate::Progress {
            task_id,
            bytes_done: size,
            bytes_total: size,
        });
    }
    Ok(())
}

/// Asks the receiver how many bytes it has, which is the resume offset.
async fn upload_offset_query(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    file_id: &str,
    token: &str,
) -> Result<u64> {
    let url = format!(
        "{base_url}{RESUME_OFFSET_PATH}?sessionId={session_id}&fileId={file_id}&token={token}"
    );
    let ack: UploadAck = client
        .post(url)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(ack.received)
}

/// Uploads the rest of the file from `offset` and returns the byte count the receiver reports.
async fn upload_range(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    file_id: &str,
    token: &str,
    offset: u64,
    path: &Path,
) -> Result<u64> {
    use tokio::io::AsyncSeekExt;
    let mut file = tokio::fs::File::open(path).await?;
    file.seek(std::io::SeekFrom::Start(offset)).await?;
    let stream = tokio_util::io::ReaderStream::new(file);
    let body = reqwest::Body::wrap_stream(stream);
    let url = format!(
        "{base_url}{API_PREFIX}/upload?sessionId={session_id}&fileId={file_id}&token={token}&offset={offset}"
    );
    let ack: UploadAck = client
        .post(url)
        .body(body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(ack.received)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{DeviceType, TransportProtocol, PROTOCOL_VERSION};

    fn sender_info() -> DeviceInfo {
        DeviceInfo {
            alias: "tester".into(),
            version: PROTOCOL_VERSION.into(),
            device_model: None,
            device_type: Some(DeviceType::Desktop),
            fingerprint: "test-fp".into(),
            port: None,
            protocol: Some(TransportProtocol::Http),
            download: None,
        }
    }

    #[tokio::test]
    async fn sends_and_verifies_a_file_over_loopback() {
        let dir = tempfile::tempdir().unwrap();
        let save_dir = dir.path().join("recv");
        tokio::fs::create_dir_all(&save_dir).await.unwrap();

        let src = dir.path().join("source.bin");
        let payload = vec![7u8; 500 * 1024];
        tokio::fs::write(&src, &payload).await.unwrap();

        let receiver = Receiver::start(
            "127.0.0.1:0".parse().unwrap(),
            Arc::new(AcceptAll {
                save_dir: save_dir.clone(),
            }),
            sender_info(),
            None,
            None,
        )
        .await
        .unwrap();
        let base = format!("http://{}", receiver.local_addr());

        send_file(&base, &sender_info(), &src, None, None)
            .await
            .unwrap();

        let got = tokio::fs::read(save_dir.join("source.bin")).await.unwrap();
        assert_eq!(got, payload);
        // The temporary file is gone, cleaned up by the rename.
        assert!(!save_dir.join(format!("source.bin{PART_SUFFIX}")).exists());

        receiver.shutdown().await;
    }

    #[tokio::test]
    async fn sender_reports_intermediate_confirmed_offsets_and_stops_monitoring() {
        use std::sync::atomic::{AtomicU64, Ordering};
        let bytes = Arc::new(AtomicU64::new(0));
        let app = Router::new()
            .route(
                &format!("{API_PREFIX}/prepare-upload"),
                post(|Json(req): Json<PrepareUploadRequest>| async move {
                    Json(PrepareUploadResponse {
                        session_id: "session".into(),
                        files: req
                            .files
                            .keys()
                            .map(|id| (id.clone(), "token".into()))
                            .collect(),
                    })
                }),
            )
            .route(
                RESUME_OFFSET_PATH,
                post(|State(bytes): State<Arc<AtomicU64>>| async move {
                    Json(serde_json::json!({ "received": bytes.load(Ordering::SeqCst) }))
                }),
            )
            .route(
                &format!("{API_PREFIX}/upload"),
                post(
                    |State(bytes): State<Arc<AtomicU64>>, body: Body| async move {
                        let mut stream = body.into_data_stream();
                        while let Some(chunk) = stream.next().await {
                            bytes.fetch_add(chunk.unwrap().len() as u64, Ordering::SeqCst);
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                        Json(serde_json::json!({ "received": bytes.load(Ordering::SeqCst) }))
                    },
                ),
            )
            .with_state(bytes);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("progress.bin");
        let size = 1024 * 1024;
        tokio::fs::write(&file, vec![8u8; size]).await.unwrap();
        let (sink, mut updates) = tokio::sync::mpsc::unbounded_channel();
        send_file_with_progress(
            &format!("http://{address}"),
            &sender_info(),
            &file,
            None,
            Some((sink, "observed".into())),
            None,
        )
        .await
        .unwrap();
        let mut samples = Vec::new();
        while let Ok(TransferUpdate::Progress {
            task_id,
            bytes_done,
            bytes_total,
        }) = updates.try_recv()
        {
            assert_eq!(task_id, "observed");
            assert_eq!(bytes_total, size as u64);
            samples.push(bytes_done);
        }
        assert!(
            samples.iter().any(|&n| n > 0 && n < size as u64),
            "missing intermediate confirmed progress: {samples:?}"
        );
        assert_eq!(samples.last(), Some(&(size as u64)));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(updates.try_recv().is_err());
        server.abort();
        let _ = server.await;
    }

    #[tokio::test]
    async fn zero_byte_file_is_actually_created_at_receiver() {
        let dir = tempfile::tempdir().unwrap();
        let save = dir.path().join("save");
        tokio::fs::create_dir_all(&save).await.unwrap();
        let file = dir.path().join("empty.txt");
        tokio::fs::write(&file, b"").await.unwrap();
        let receiver = Receiver::start(
            "127.0.0.1:0".parse().unwrap(),
            Arc::new(AcceptAll {
                save_dir: save.clone(),
            }),
            sender_info(),
            None,
            None,
        )
        .await
        .unwrap();
        send_file(
            &format!("http://{}", receiver.local_addr()),
            &sender_info(),
            &file,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            tokio::fs::metadata(save.join("empty.txt"))
                .await
                .unwrap()
                .len(),
            0
        );
        receiver.shutdown().await;
    }

    #[tokio::test]
    async fn reject_policy_refuses_transfer() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("x.bin");
        tokio::fs::write(&src, b"hello").await.unwrap();

        let receiver = Receiver::start(
            "127.0.0.1:0".parse().unwrap(),
            Arc::new(RejectAll),
            sender_info(),
            None,
            None,
        )
        .await
        .unwrap();
        let base = format!("http://{}", receiver.local_addr());

        assert!(send_file(&base, &sender_info(), &src, None, None)
            .await
            .is_err());
        receiver.shutdown().await;
    }

    #[tokio::test]
    async fn resumable_upload_appends_from_offset() {
        let dir = tempfile::tempdir().unwrap();
        let save_dir = dir.path().join("recv");
        tokio::fs::create_dir_all(&save_dir).await.unwrap();
        let receiver = Receiver::start(
            "127.0.0.1:0".parse().unwrap(),
            Arc::new(AcceptAll {
                save_dir: save_dir.clone(),
            }),
            sender_info(),
            None,
            None,
        )
        .await
        .unwrap();
        let base = format!("http://{}", receiver.local_addr());
        let client = reqwest::Client::new();

        let payload: Vec<u8> = (0..300_000u32).map(|i| i as u8).collect();
        let sha = {
            use sha2::{Digest, Sha256};
            crate::checksum::hex_lower(&Sha256::digest(&payload))
        };
        let file_id = "f1".to_string();
        let dto = FileDto {
            id: file_id.clone(),
            file_name: "resumed.bin".to_string(),
            size: payload.len() as u64,
            file_type: "application/octet-stream".to_string(),
            sha256: Some(sha),
            preview: None,
            metadata: None,
        };
        let mut files = HashMap::new();
        files.insert(file_id.clone(), dto);
        let req = PrepareUploadRequest {
            info: sender_info(),
            files,
        };
        let prepared: PrepareUploadResponse = client
            .post(format!("{base}{API_PREFIX}/prepare-upload"))
            .json(&req)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let token = prepared.files.get(&file_id).unwrap().clone();
        let sid = prepared.session_id;
        let half = payload.len() / 2;

        // First leg, standing in for an interruption: half arrives, the .part stays, and nothing
        // has reached the target yet.
        let ack1: UploadAck = client
            .post(format!(
                "{base}{API_PREFIX}/upload?sessionId={sid}&fileId={file_id}&token={token}&offset=0"
            ))
            .body(payload[..half].to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ack1.received, half as u64);
        assert!(!save_dir.join("resumed.bin").exists());

        // The offset query has to report the bytes received so far.
        let probe: UploadAck = client
            .post(format!(
                "{base}{RESUME_OFFSET_PATH}?sessionId={sid}&fileId={file_id}&token={token}"
            ))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(probe.received, half as u64);

        // Second leg: the rest is sent on from that offset, then checked and written out.
        let ack2: UploadAck = client
            .post(format!(
                "{base}{API_PREFIX}/upload?sessionId={sid}&fileId={file_id}&token={token}&offset={half}"
            ))
            .body(payload[half..].to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ack2.received, payload.len() as u64);

        let got = tokio::fs::read(save_dir.join("resumed.bin")).await.unwrap();
        assert_eq!(got, payload);
        receiver.shutdown().await;
    }
}
