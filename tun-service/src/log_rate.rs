//! Caps how often core logs reach the disk and the UI. It never throttles network
//! requests and never drops client control errors.
use std::time::{Duration, Instant};

pub struct CoreLogLimiter {
    started: Instant,
    ordinary: usize,
    important: usize,
    suppressed: u64,
}

impl CoreLogLimiter {
    pub fn new(now: Instant) -> Self {
        Self {
            started: now,
            ordinary: 0,
            important: 0,
            suppressed: 0,
        }
    }

    pub fn accept(&mut self, now: Instant, line: &str) -> (bool, Option<String>) {
        let summary = if now.duration_since(self.started) >= Duration::from_secs(1) {
            self.started = now;
            self.ordinary = 0;
            self.important = 0;
            self.finish()
        } else {
            None
        };
        // Errors and warnings get their own budget: a burst of connection logs must
        // not squeeze out every trace of an actual failure.
        let important = ["ERROR", "WARN", "FATAL", "PANIC"]
            .iter()
            .any(|level| line.contains(level));
        let (count, limit) = if important {
            (&mut self.important, 50)
        } else {
            (&mut self.ordinary, 200)
        };
        if *count < limit {
            *count += 1;
            (true, summary)
        } else {
            self.suppressed += 1;
            (false, summary)
        }
    }

    pub fn finish(&mut self) -> Option<String> {
        let count = std::mem::take(&mut self.suppressed);
        (count > 0)
            .then(|| format!("[log-rate-limit] omitted {count} core log lines during a burst"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn burst_is_bounded_and_reserves_error_budget() {
        let now = Instant::now();
        let mut limiter = CoreLogLimiter::new(now);
        let mut accepted = 0;
        for _ in 0..100_000 {
            accepted += usize::from(limiter.accept(now, "INFO inbound connection").0);
        }
        assert_eq!(accepted, 200);
        for _ in 0..50 {
            assert!(limiter.accept(now, "ERROR dial failed").0);
        }
        assert!(!limiter.accept(now, "WARN retry").0);
        let (allowed, summary) = limiter.accept(now + Duration::from_secs(1), "INFO recovered");
        assert!(allowed);
        assert!(summary.unwrap().contains("99801"));
        assert!(
            limiter
                .accept(now + Duration::from_secs(1), "ERROR new failure")
                .0
        );
        assert!(limiter.finish().is_none());
    }

    #[test]
    fn eof_reports_suppressed_lines_once() {
        let now = Instant::now();
        let mut limiter = CoreLogLimiter::new(now);
        for _ in 0..203 {
            limiter.accept(now, "INFO udp");
        }
        assert!(limiter.finish().unwrap().contains("omitted 3 "));
        assert!(limiter.finish().is_none());
    }
}
