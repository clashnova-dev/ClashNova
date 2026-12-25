//! A provider's original text is cached on its own: a path inside a subscription is never used as
//! a local path, so it cannot overwrite an arbitrary file.
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path, time::Duration};

pub fn fetch_bytes(
    dir: &Path,
    url: &str,
    headers: &BTreeMap<String, String>,
    max_age: u64,
    force: bool,
    download: impl FnOnce(HeaderMap) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    crate::subscription_url::validate_provider(url)?;
    if headers.len() > 32 || max_age > 604800 {
        return Err("native.subscriptionUrlInvalid".into());
    }
    let mut parsed = HeaderMap::new();
    for (name, value) in headers {
        if value.len() > 8192
            || ["host", "content-length", "connection", "transfer-encoding"]
                .contains(&name.to_ascii_lowercase().as_str())
        {
            return Err("native.subscriptionUrlInvalid".into());
        }
        let name =
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| "native.subscriptionUrlInvalid")?;
        let mut value =
            HeaderValue::from_str(value).map_err(|_| "native.subscriptionUrlInvalid")?;
        value.set_sensitive(true);
        parsed.insert(name, value);
    }
    let key = serde_json::to_vec(&(url, headers)).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{:x}.source", Sha256::digest(key)));
    if !force
        && std::fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| max_age == 0 || age < Duration::from_secs(max_age))
    {
        return std::fs::read(path).map_err(|e| e.to_string());
    }
    let raw = download(parsed)?;
    if raw.len() > 2 * 1024 * 1024 {
        return Err("error.subscriptionTooLarge".into());
    }
    crate::storage::write_private(&path, &raw)?;
    Ok(raw)
}

#[cfg(test)]
pub fn fetch(
    dir: &Path,
    url: &str,
    headers: &BTreeMap<String, String>,
    max_age: u64,
    force: bool,
    download: impl FnOnce(HeaderMap) -> Result<String, String>,
) -> Result<String, String> {
    let bytes = fetch_bytes(dir, url, headers, max_age, force, |headers| {
        download(headers).map(String::into_bytes)
    })?;
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binary_mrs_cache_preserves_non_utf8_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let headers = BTreeMap::new();
        let raw = vec![0x28, 0xb5, 0x2f, 0xfd, 0, 0xff, 0x80];
        assert_eq!(
            fetch_bytes(
                dir.path(),
                "https://example.test/a.mrs",
                &headers,
                3600,
                false,
                |_| Ok(raw.clone())
            )
            .unwrap(),
            raw
        );
        assert_eq!(
            fetch_bytes(
                dir.path(),
                "https://example.test/a.mrs",
                &headers,
                3600,
                false,
                |_| panic!("must use binary cache")
            )
            .unwrap(),
            raw
        );
    }
    #[test]
    fn caches_source_and_preserves_previous_download_on_failure() {
        let dir = tempfile::tempdir().unwrap();
        let headers = BTreeMap::new();
        let url = "https://example.test/provider";
        assert_eq!(
            fetch(dir.path(), url, &headers, 3600, false, |_| Ok(
                "proxies: []\r\n".into()
            ))
            .unwrap(),
            "proxies: []\r\n"
        );
        assert_eq!(
            fetch(dir.path(), url, &headers, 3600, false, |_| panic!(
                "cache expected"
            ))
            .unwrap(),
            "proxies: []\r\n"
        );
        assert!(fetch(dir.path(), url, &headers, 3600, true, |_| Err(
            "offline".into()
        ))
        .is_err());
        assert!(fetch(dir.path(), url, &headers, 3600, false, |_| panic!(
            "old cache expected"
        ))
        .is_ok());
        assert!(fetch(
            dir.path(),
            url,
            &BTreeMap::from([("Authorization".into(), "different".into())]),
            3600,
            false,
            |_| Err("separate key".into())
        )
        .is_err());
        assert!(fetch(
            dir.path(),
            url,
            &BTreeMap::from([("Host".into(), "bad".into())]),
            3600,
            false,
            |_| panic!()
        )
        .is_err());
    }
}

#[cfg(test)]
mod http_tests {
    use super::*;
    use std::io::{Read, Write};
    #[test]
    fn downloads_provider_headers_and_caches_exact_source() {
        for provider in [false, true] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/provider", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = Vec::new();
                let mut byte = [0];
                while !request.ends_with(b"\r\n\r\n") {
                    stream.read_exact(&mut byte).unwrap();
                    request.extend_from_slice(&byte);
                }
                let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
                assert!(request.contains("authorization: bearer fixture"));
                assert!(request.contains("user-agent: clash.meta"));
                let body = b"# source\r\nproxies: []\r\n";
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                stream.write_all(body).unwrap();
            });
            let dir = tempfile::tempdir().unwrap();
            let headers = BTreeMap::from([("Authorization".into(), "Bearer fixture".into())]);
            let raw = fetch(dir.path(), &url, &headers, 0, true, |headers| {
                crate::subscriptions::download(url.clone(), headers, provider).map(|r| r.raw)
            })
            .unwrap();
            assert_eq!(raw, "# source\r\nproxies: []\r\n");
            server.join().unwrap();
            assert_eq!(
                fetch(dir.path(), &url, &headers, 0, false, |_| panic!(
                    "zero interval must retain cached data"
                ))
                .unwrap(),
                raw
            );
        }
    }
    #[test]
    fn authenticated_provider_cannot_forward_headers_to_redirect_origin() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/provider", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            stream.read(&mut request).unwrap();
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://example.test/other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let mut headers = HeaderMap::new();
        headers.insert("Authorization", HeaderValue::from_static("Bearer fixture"));
        assert!(crate::subscriptions::download(url, headers, true).is_err());
        server.join().unwrap();
    }
}
