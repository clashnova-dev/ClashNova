//! The transport of an app update. Each shell's updater judges the manifest and its signature; a
//! proxy or a mirror only changes where the bytes come from, never what is accepted.

use crate::custom_rules::http_url;
use std::{io::Read, time::Duration};

/// `original` fetched from the mirror at `base` instead, keeping the file name.
pub fn mirror_url(base: &str, original: &reqwest::Url) -> Result<reqwest::Url, String> {
    let mut url = http_url(base, true)?;
    if url.query().is_some() {
        return Err("customRules.invalidUrl".into());
    }
    let file = original
        .path_segments()
        .and_then(|mut parts| parts.next_back())
        .filter(|s| !s.is_empty())
        .ok_or("customRules.invalidUrl")?;
    // path_segments hands back already-encoded segments, and push would encode %20 again into
    // %2520. set_path keeps the existing escaping, which is what lets a file name with spaces,
    // non-ASCII characters or a + be downloaded from a mirror.
    url.set_path(&format!("{}/{}", url.path().trim_end_matches('/'), file));
    Ok(url)
}

/// As `mirror_url`, for a shell that holds the address as text.
pub fn mirrored(base: &str, original: &str) -> Result<String, String> {
    let original = reqwest::Url::parse(original).map_err(|_| "customRules.invalidUrl")?;
    Ok(mirror_url(base, &original)?.to_string())
}

/// Streams `url` into `sink`, through `proxy` or else directly: the system's proxy settings are
/// not consulted, so "not through the proxy" means what it says.
pub fn download(
    url: &str,
    proxy: Option<&str>,
    timeout: Duration,
    mut sink: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let mut builder = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(timeout);
    if let Some(proxy) = proxy {
        builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| e.to_string())?);
    }
    let mut response = builder
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .send()
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let mut chunk = vec![0; 64 * 1024];
    loop {
        match response.read(&mut chunk).map_err(|e| e.to_string())? {
            0 => return Ok(()),
            read => sink(&chunk[..read])?,
        }
    }
}

/// The body of a small file, such as a manifest or its signature.
pub fn fetch(url: &str, proxy: Option<&str>, limit: usize) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    download(url, proxy, Duration::from_secs(20), |chunk| {
        if body.len() + chunk.len() > limit {
            return Err("error.updateCheckFailed".into());
        }
        body.extend_from_slice(chunk);
        Ok(())
    })?;
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn mirror_preserves_encoded_installer_names() {
        for file in [
            "ClashNova%20Setup.exe",
            "%E6%B5%8B%E8%AF%95.app.tar.gz",
            "App+arm64.AppImage",
            "App%2520.exe",
        ] {
            let original = format!("https://source.example/{file}?download=1");
            assert_eq!(
                mirrored("https://mirror.example/v1%20stable", &original).unwrap(),
                format!("https://mirror.example/v1%20stable/{file}")
            );
        }
    }

    #[test]
    fn installer_mirror_keeps_filename_and_prefix() {
        let original = "https://github.com/org/repo/releases/download/v1/App.exe";
        assert_eq!(
            mirrored("https://mirror.example/releases/v1/", original).unwrap(),
            "https://mirror.example/releases/v1/App.exe"
        );
        assert!(mirrored("http://mirror.example/", original).is_err());
        assert!(mirrored("https://mirror.example/?token=x", original).is_err());
    }

    /// Answers one request with `body` and hands back its request line.
    fn serve(body: &'static [u8]) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 2048];
            let length = stream.read(&mut request).unwrap();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(body).unwrap();
            String::from_utf8_lossy(&request[..length])
                .lines()
                .next()
                .unwrap_or_default()
                .to_string()
        });
        (address, served)
    }

    #[test]
    fn fetches_directly_or_through_the_given_proxy_and_respects_the_limit() {
        let (address, served) = serve(b"manifest");
        let url = format!("http://{address}/latest.json");
        assert_eq!(fetch(&url, None, 64).unwrap(), b"manifest");
        assert_eq!(served.join().unwrap(), "GET /latest.json HTTP/1.1");

        // The "proxy" is asked for the whole address of a host that does not exist.
        let (address, served) = serve(b"proxied");
        let proxy = format!("http://{address}");
        let body = fetch("http://updates.invalid/latest.json", Some(&proxy), 64).unwrap();
        assert_eq!(body, b"proxied");
        assert_eq!(
            served.join().unwrap(),
            "GET http://updates.invalid/latest.json HTTP/1.1"
        );

        let (address, _served) = serve(b"far too large");
        let url = format!("http://{address}/latest.json");
        assert_eq!(fetch(&url, None, 4).unwrap_err(), "error.updateCheckFailed");
    }
}
