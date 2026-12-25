//! Verify HTTPS through the new local proxy. One unhealthy probe must not hold up a good one.
use std::{
    future::Future,
    net::{SocketAddr, TcpStream},
    thread,
    time::{Duration, Instant},
};
pub const EGRESS_TIMEOUT: Duration = Duration::from_secs(4);
pub const LISTENER_TIMEOUT: Duration = Duration::from_secs(30);

/// Cold starts (including rule-set loading) may exceed five seconds on Windows.
/// Polling also renews the service lease; a dead core fails immediately.
pub fn wait_for_listener(
    addr: SocketAddr,
    timeout: Duration,
    mut poll: impl FnMut() -> Result<Option<String>, String>,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = poll()? {
            return Err(crate::message::msg(
                "native.coreStartFailed",
                &[("status", crate::message::text(status))],
            ));
        }
        if TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(crate::message::msg(
                "native.coreListenTimeout",
                &[
                    ("seconds", timeout.as_secs().into()),
                    ("port", addr.port().into()),
                ],
            ));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// Reachability of an external site is only a diagnostic: the takeover goes on only while the
/// core is alive and the local proxy is listening. The process is polled while we wait and the TUN
/// service's lease is renewed, so the core exiting is not mistaken for the site timing out.
pub fn wait_for_egress(
    receiver: std::sync::mpsc::Receiver<Result<(), String>>,
    addr: SocketAddr,
    timeout: Duration,
    mut poll: impl FnMut() -> Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = poll()? {
            return Err(crate::message::msg(
                "native.coreStartFailed",
                &[("status", crate::message::text(status))],
            ));
        }
        let result = match receiver.recv_timeout(
            deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(200)),
        ) {
            Ok(result) => result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => {
                continue
            }
            Err(_) => Err("native.proxyEgressTimeout".into()),
        };
        // A successful response and the process exiting can happen at once, so the process and the
        // local listener are checked again before returning.
        wait_for_listener(addr, Duration::ZERO, &mut poll)?;
        return Ok(result.err());
    }
}

async fn first_success<A, B>(first: A, second: B) -> Result<(), String>
where
    A: Future<Output = Result<(), String>>,
    B: Future<Output = Result<(), String>>,
{
    tokio::pin!(first, second);
    tokio::select! {
        result = &mut first => match result { Ok(()) => Ok(()), Err(a) => second.await.map_err(|b| format!("{a}; {b}")) },
        result = &mut second => match result { Ok(()) => Ok(()), Err(b) => first.await.map_err(|a| format!("{a}; {b}")) },
    }
}

pub fn check_proxy_egress(port: u16) -> Result<(), String> {
    let proxy =
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|e| e.to_string())?;
    // Every request goes through this exact local proxy; never fall back to the host network.
    let client = reqwest::Client::builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(EGRESS_TIMEOUT)
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|e| e.to_string())?;
    // Called from a thread of its own, which has no async runtime yet.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(async {
        let check = |url| {
            let client = client.clone();
            async move {
                let response = client.get(url).send().await.map_err(|error| {
                    let mut detail = error.to_string();
                    let mut cause = std::error::Error::source(&error);
                    while let Some(next) = cause {
                        detail.push_str(": ");
                        detail.push_str(&next.to_string());
                        cause = next.source();
                    }
                    detail
                })?;
                if response.status().is_success() {
                    Ok(())
                } else {
                    Err(crate::message::msg(
                        "native.probeHttpStatus",
                        &[("status", crate::message::text(response.status()))],
                    ))
                }
            }
        };
        tokio::time::timeout(
            EGRESS_TIMEOUT,
            first_success(
                first_success(
                    check("https://cp.cloudflare.com/generate_204"),
                    check("https://www.gstatic.com/generate_204"),
                ),
                first_success(
                    check("https://www.apple.com/library/test/success.html"),
                    check("https://detectportal.firefox.com/success.txt"),
                ),
            ),
        )
        .await
        .map_err(|_| "native.proxyEgressTimeout".to_owned())?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        time::Instant,
    };
    #[test]
    fn listener_wait_handles_delayed_start_and_polls_process() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let mut polls = 0;
        let mut live = None;
        wait_for_listener(addr, Duration::from_secs(1), || {
            polls += 1;
            if polls == 3 {
                live = Some(TcpListener::bind(addr).unwrap());
            }
            Ok(None)
        })
        .unwrap();
        assert_eq!(polls, 3);
    }
    #[test]
    fn listener_wait_reports_timeout_exit_and_poll_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        // A listener alone must not mask a core that has exited.
        assert!(
            wait_for_listener(addr, Duration::from_secs(30), || Ok(Some("exit 1".into())))
                .unwrap_err()
                .contains("native.coreStartFailed")
        );
        assert_eq!(
            wait_for_listener(addr, Duration::from_secs(30), || Err("poll failed".into())),
            Err("poll failed".into())
        );
        drop(listener);
        let error = wait_for_listener(addr, Duration::ZERO, || Ok(None)).unwrap_err();
        assert!(error.contains("native.coreListenTimeout"));
        assert!(error.contains(&addr.port().to_string()));
    }
    struct Cancelled(Arc<AtomicBool>);
    impl Drop for Cancelled {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    #[test]
    fn a_slow_probe_is_cancelled_when_the_other_succeeds() {
        run(async {
            let cancelled = Arc::new(AtomicBool::new(false));
            let guard = Cancelled(cancelled.clone());
            let stalled = async move {
                let _guard = guard;
                std::future::pending::<Result<(), String>>().await
            };
            let ready = async {
                tokio::time::sleep(Duration::from_millis(20)).await;
                Ok(())
            };
            let started = Instant::now();
            tokio::time::timeout(Duration::from_millis(300), first_success(stalled, ready))
                .await
                .unwrap()
                .unwrap();
            assert!(started.elapsed() < Duration::from_millis(300));
            assert!(cancelled.load(Ordering::SeqCst));
        });
    }
    #[test]
    fn an_early_failure_waits_for_the_other_probe_but_two_failures_keep_both_causes() {
        run(async {
            first_success(async { Err("first failed".into()) }, async { Ok(()) })
                .await
                .unwrap();
            let error = first_success(async { Err("first failed".into()) }, async {
                Err("second failed".into())
            })
            .await
            .unwrap_err();
            assert!(error.contains("first failed") && error.contains("second failed"));
        });
    }
    #[test]
    fn backup_probe_succeeds_when_primary_pair_fails() {
        run(async {
            let cancelled = Arc::new(AtomicBool::new(false));
            let guard = Cancelled(cancelled.clone());
            first_success(
                first_success(async { Err("cloudflare timeout".into()) }, async {
                    Err("google timeout".into())
                }),
                first_success(async { Ok(()) }, async move {
                    let _guard = guard;
                    std::future::pending::<Result<(), String>>().await
                }),
            )
            .await
            .unwrap();
            assert!(cancelled.load(Ordering::SeqCst));
        });
    }

    #[test]
    fn all_probe_failures_are_advisory_for_a_live_listener() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let failure = "cloudflare timeout; google timeout; apple timeout; firefox timeout";
        tx.send(Err(failure.to_string())).unwrap();
        let result = wait_for_egress(
            rx,
            listener.local_addr().unwrap(),
            Duration::from_secs(1),
            || Ok(None),
        );
        assert_eq!(result, Ok(Some(failure.to_string())));
    }

    #[test]
    fn unresponsive_probe_has_a_bounded_wait_and_keeps_heartbeats() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (_tx, rx) = std::sync::mpsc::channel();
        let started = Instant::now();
        let mut polls = 0;
        let result = wait_for_egress(
            rx,
            listener.local_addr().unwrap(),
            Duration::from_millis(250),
            || {
                polls += 1;
                Ok(None)
            },
        );
        assert_eq!(result, Ok(Some("native.proxyEgressTimeout".into())));
        // One wait can consume the whole short timeout on a busy runner.
        assert!(polls >= 1);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn disconnected_probe_worker_is_advisory_not_a_start_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        drop(tx);
        assert_eq!(
            wait_for_egress(
                rx,
                listener.local_addr().unwrap(),
                Duration::from_secs(1),
                || Ok(None)
            ),
            Ok(Some("native.proxyEgressTimeout".into()))
        );
    }

    #[test]
    fn closed_listener_and_process_failure_still_prevent_startup() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        for observation in [Ok(()), Err("external timeout".to_string())] {
            let (tx, rx) = std::sync::mpsc::channel();
            tx.send(observation).unwrap();
            let error = wait_for_egress(rx, addr, Duration::from_secs(1), || Ok(None)).unwrap_err();
            assert!(error.contains("native.coreListenTimeout"));
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        for process in [
            Ok(Some("exit 1".to_string())),
            Err("service failed".to_string()),
        ] {
            let (tx, rx) = std::sync::mpsc::channel();
            tx.send(Ok(())).unwrap();
            assert!(wait_for_egress(
                rx,
                listener.local_addr().unwrap(),
                Duration::from_secs(1),
                || process.clone()
            )
            .is_err());
        }
    }

    #[test]
    fn a_probe_success_cannot_hide_a_core_that_just_exited() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Ok(())).unwrap();
        let mut polls = 0;
        let result = wait_for_egress(
            rx,
            listener.local_addr().unwrap(),
            Duration::from_secs(1),
            || {
                polls += 1;
                Ok((polls == 2).then(|| "exit 1".to_string()))
            },
        );
        assert!(result.unwrap_err().contains("native.coreStartFailed"));
    }

    #[test]
    fn a_closed_local_proxy_never_succeeds_via_the_system_network() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(check_proxy_egress(port).is_err());
    }
    #[test]
    #[ignore = "read-only live HTTPS benchmark; requires AIRPORT_STARTUP_TEST_PROXY"]
    fn benchmark_live_proxy_verification() {
        let port: u16 = std::env::var("AIRPORT_STARTUP_TEST_PROXY")
            .unwrap()
            .parse()
            .unwrap();
        for _ in 0..3 {
            let started = Instant::now();
            let client = reqwest::blocking::Client::builder()
                .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).unwrap())
                .timeout(EGRESS_TIMEOUT)
                .build()
                .unwrap();
            let previous = client
                .get("https://www.cloudflare.com/cdn-cgi/trace")
                .send()
                .map(|r| r.status().is_success());
            eprintln!(
                "previous single-probe: {} ms, success={}",
                started.elapsed().as_millis(),
                matches!(previous, Ok(true))
            );
            let started = Instant::now();
            let current = check_proxy_egress(port);
            eprintln!(
                "parallel verification: {} ms, success={}",
                started.elapsed().as_millis(),
                current.is_ok()
            );
            assert!(
                current.is_ok(),
                "explicit loopback proxy failed: {current:?}"
            );
        }
    }
}
