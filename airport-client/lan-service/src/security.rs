//! Identity, pairing and input validation (LAN-007).
//!
//! The scaffolding stage covers the two security boundaries that are pure logic: computing a
//! certificate fingerprint, and validating file names and paths. Certificate generation and
//! persisting TOFU pairings land later (see section 5 of the design doc).

use crate::error::{LanError, Result};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};

/// A certificate's fingerprint: SHA-256 over the DER bytes, as lowercase hex.
///
/// In HTTPS mode LocalSend's `fingerprint` is exactly that SHA-256, which is what TOFU
/// remembers and pins against.
pub fn fingerprint_of(cert_der: &[u8]) -> String {
    hex_lower(&Sha256::digest(cert_der))
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

/// Device names Windows reserves, matched ignoring the extension and the case.
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Sanitizes a file name supplied by a peer down to a single name component, refusing an empty
/// name, `.`/`..`, path separators, control characters and the Windows reserved names. This is
/// what stops directory traversal and writes outside the target (see section 5 of the design doc).
pub fn sanitize_file_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err(LanError::InvalidPath(raw.to_string()));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(LanError::InvalidPath(raw.to_string()));
    }
    if name.chars().any(|c| c.is_control()) {
        return Err(LanError::InvalidPath(raw.to_string()));
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        return Err(LanError::InvalidPath(raw.to_string()));
    }
    Ok(name.to_string())
}

/// Joins the sanitized file name inside the target directory and confirms the result has not
/// escaped `base`.
///
/// Every destination path is joined here in Rust; the frontend must never join one itself
/// (the constraint in section 9 of the design doc).
pub fn resolve_within(base: &Path, file_name: &str) -> Result<PathBuf> {
    let clean = sanitize_file_name(file_name)?;
    let candidate = base.join(&clean);
    // The final path may not contain a parent component of any kind.
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(LanError::InvalidPath(file_name.to_string()));
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_separators_and_reserved() {
        assert!(sanitize_file_name("../etc/passwd").is_err());
        assert!(sanitize_file_name("a/b.txt").is_err());
        assert!(sanitize_file_name("a\\b.txt").is_err());
        assert!(sanitize_file_name("..").is_err());
        assert!(sanitize_file_name("").is_err());
        assert!(sanitize_file_name("CON").is_err());
        assert!(sanitize_file_name("con.txt").is_err());
        assert!(sanitize_file_name("report.pdf").is_ok());
    }

    #[test]
    fn resolve_stays_within_base() {
        let base = Path::new("/tmp/recv");
        assert!(resolve_within(base, "ok.bin").is_ok());
        assert!(resolve_within(base, "../escape").is_err());
    }

    #[test]
    fn fingerprint_is_lowercase_hex() {
        let fp = fingerprint_of(b"hello");
        assert_eq!(fp.len(), 64);
        assert!(fp
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }
}
