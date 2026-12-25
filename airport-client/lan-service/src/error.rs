//! The one error type. Every outward-facing interface returns [`Result`] and never calls
//! `unwrap()` (see section 14 of the design doc).

use thiserror::Error;

pub type Result<T> = std::result::Result<T, LanError>;

#[derive(Debug, Error)]
pub enum LanError {
    #[error("Invalid text message")]
    InvalidText,
    #[error("Peer does not support text messages")]
    TextUnsupported,
    /// A scaffolding-stage placeholder: the feature behind it is not implemented yet.
    #[error("功能尚未实现: {0}")]
    Unimplemented(&'static str),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON 序列化错误: {0}")]
    Serde(#[from] serde_json::Error),

    #[error("SQLite 错误: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("HTTP 请求错误: {0}")]
    Http(#[from] reqwest::Error),

    /// An illegal file name or path, which may be an attempt at directory traversal or a
    /// symlink attack.
    #[error("非法路径: {0}")]
    InvalidPath(String),

    /// The device is not paired, or its certificate fingerprint does not match the record.
    #[error("设备未信任或指纹不匹配: {0}")]
    Untrusted(String),

    #[error("传输被对端拒绝")]
    Rejected,

    #[error("传输已取消")]
    Canceled,

    #[error("完整性校验失败: 期望 {expected}, 实际 {actual}")]
    ChecksumMismatch { expected: String, actual: String },

    #[error("协议错误: {0}")]
    Protocol(String),

    #[error("配置错误: {0}")]
    Config(String),
}
