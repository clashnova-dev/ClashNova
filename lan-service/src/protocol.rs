//! The message structures of the LocalSend v2 compatible protocol.
//!
//! Field names follow the LocalSend spec exactly (camelCase) and every private extension is an
//! optional field, so a third-party LocalSend app interoperates with us out of the box
//! (see sections 4 and 4.4 of the design doc).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// The prefix of LocalSend's HTTP API.
pub const API_PREFIX: &str = "/api/localsend/v2";
/// The default port. UDP multicast and HTTP/TCP share it, and it is configurable.
pub const DEFAULT_PORT: u16 = 53317;
/// The protocol version this implementation announces.
pub const PROTOCOL_VERSION: &str = "2.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceType {
    Desktop,
    Laptop,
    /// The "mobile" older versions report is normalised to phone.
    #[serde(alias = "mobile")]
    Phone,
    Tablet,
    /// The "headless" older versions report is normalised to server.
    #[serde(alias = "headless")]
    Server,
    Tv,
    /// The fallback for anything unrecognised, such as the older "web".
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransportProtocol {
    Http,
    Https,
}

/// Device details, used both for discovery registration and as prepare-upload's `info` field.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub alias: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_type: Option<DeviceType>,
    pub fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<TransportProtocol>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download: Option<bool>,
}

/// The UDP multicast announce message: the device details plus the `announce` flag.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MulticastAnnounce {
    #[serde(flatten)]
    pub device: DeviceInfo,
    /// When true the receiver has to answer, over HTTP register or a multicast reply.
    pub announce: bool,
}

/// How prepare-upload describes one file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDto {
    pub id: String,
    pub file_name: String,
    pub size: u64,
    pub file_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<FileMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accessed: Option<String>,
}

/// The `POST /prepare-upload` request body.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareUploadRequest {
    pub info: DeviceInfo,
    /// Keyed by fileId, matching each `FileDto.id`.
    pub files: HashMap<String, FileDto>,
}

/// The `POST /prepare-upload` response body: the session id, and an upload token per file
/// that is to be transferred.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareUploadResponse {
    pub session_id: String,
    /// Keyed by fileId; the value is that file's upload token.
    pub files: HashMap<String, String>,
}
