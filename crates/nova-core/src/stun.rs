//! What a browser's WebRTC would learn about this computer: the addresses a STUN server sees its
//! UDP come from. A system proxy does not carry UDP, so there that is the direct address; the TUN
//! service routes STUN through the node.

use serde::Serialize;
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs, UdpSocket},
    time::{Duration, Instant},
};

const COOKIE: [u8; 4] = [0x21, 0x12, 0xA4, 0x42];

#[derive(Serialize, Debug)]
pub struct Observation {
    /// "off": no server is named; "none": no request could be sent; "timeout": nothing
    /// answered; "addresses": `ips` holds what the server saw.
    pub kind: &'static str,
    pub ips: Vec<String>,
}

/// Asks the server of `url` (`stun:host[:port]`) over IPv4 and IPv6, waiting up to `timeout`.
pub fn observe(url: &str, timeout: Duration) -> Observation {
    let nothing = |kind| Observation {
        kind,
        ips: Vec::new(),
    };
    let Some(rest) = url.trim().strip_prefix("stun:").filter(|s| !s.is_empty()) else {
        return nothing("off");
    };
    let named_port = !rest.ends_with(']')
        && rest
            .rsplit_once(':')
            .is_some_and(|(_, port)| port.parse::<u16>().is_ok());
    let server = if named_port {
        rest.to_string()
    } else {
        format!("{rest}:3478")
    };
    let Ok(found) = server.to_socket_addrs() else {
        return nothing("none");
    };
    let found: Vec<SocketAddr> = found.collect();
    let servers = [
        found.iter().find(|a| a.is_ipv4()),
        found.iter().find(|a| a.is_ipv6()),
    ];
    let answers: Vec<Option<Option<IpAddr>>> = std::thread::scope(|scope| {
        let asking: Vec<_> = servers
            .into_iter()
            .flatten()
            .map(|server| scope.spawn(move || ask(*server, timeout)))
            .collect();
        asking
            .into_iter()
            .map(|thread| thread.join().unwrap_or(None))
            .collect()
    });
    // `None` could not send; `Some(None)` sent and heard nothing.
    if answers.iter().all(Option::is_none) {
        return nothing("none");
    }
    let ips: Vec<String> = answers
        .into_iter()
        .flatten()
        .flatten()
        .map(|ip| ip.to_string())
        .collect();
    Observation {
        kind: if ips.is_empty() {
            "timeout"
        } else {
            "addresses"
        },
        ips,
    }
}

fn ask(server: SocketAddr, timeout: Duration) -> Option<Option<IpAddr>> {
    let local: SocketAddr = if server.is_ipv4() {
        (Ipv4Addr::UNSPECIFIED, 0).into()
    } else {
        (Ipv6Addr::UNSPECIFIED, 0).into()
    };
    let socket = UdpSocket::bind(local).ok()?;
    socket.connect(server).ok()?;
    let mut id = [0u8; 12];
    getrandom::fill(&mut id).ok()?;
    // A Binding request with no attributes.
    let mut request = vec![0x00, 0x01, 0x00, 0x00];
    request.extend(COOKIE);
    request.extend(id);
    let deadline = Instant::now() + timeout;
    let mut wait = Duration::from_millis(500);
    let mut sent = false;
    let mut reply = [0u8; 576];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        // UDP loses packets: the request is repeated, further apart each time.
        if socket.send(&request).is_err() {
            break;
        }
        sent = true;
        socket.set_read_timeout(Some(wait.min(left))).ok()?;
        if let Ok(length) = socket.recv(&mut reply) {
            if let Some(ip) = mapped(&reply[..length], &id) {
                return Some(Some(ip));
            }
        }
        wait *= 2;
    }
    sent.then_some(None)
}

/// The address a Binding success response for `id` reports.
fn mapped(reply: &[u8], id: &[u8; 12]) -> Option<IpAddr> {
    if reply.len() < 20
        || reply[..2] != [0x01, 0x01]
        || reply[4..8] != COOKIE
        || reply[8..20] != *id
    {
        return None;
    }
    let length = usize::from(u16::from_be_bytes([reply[2], reply[3]]));
    let mut attributes = reply.get(20..20 + length)?;
    let mut plain = None;
    while attributes.len() >= 4 {
        let kind = u16::from_be_bytes([attributes[0], attributes[1]]);
        let size = usize::from(u16::from_be_bytes([attributes[2], attributes[3]]));
        let value = attributes.get(4..4 + size)?;
        match kind {
            // XOR-MAPPED-ADDRESS, also under its number from before the standard. It is masked
            // with the cookie and transaction id, so that no middlebox rewrites it.
            0x0020 | 0x8020 => return address(value, Some(&reply[4..20])),
            // MAPPED-ADDRESS, from old servers.
            0x0001 => plain = address(value, None),
            _ => {}
        }
        // Attributes are padded to four bytes.
        attributes = attributes
            .get(4 + size.div_ceil(4) * 4..)
            .unwrap_or_default();
    }
    plain
}

fn address(value: &[u8], mask: Option<&[u8]>) -> Option<IpAddr> {
    let family = *value.get(1)?;
    let mut bytes = value.get(4..)?.to_vec();
    if let Some(mask) = mask {
        for (byte, key) in bytes.iter_mut().zip(mask) {
            *byte ^= key;
        }
    }
    match family {
        1 => <[u8; 4]>::try_from(bytes).ok().map(IpAddr::from),
        2 => <[u8; 16]>::try_from(bytes).ok().map(IpAddr::from),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A response to `request` carrying `attributes`.
    fn response(request: &[u8], attributes: &[u8]) -> Vec<u8> {
        let mut reply = vec![0x01, 0x01];
        reply.extend((attributes.len() as u16).to_be_bytes());
        reply.extend(&request[4..20]);
        reply.extend(attributes);
        reply
    }

    fn xor_mapped(request: &[u8], family: u8, address: &[u8]) -> Vec<u8> {
        let mut value = vec![0, family, 0x12, 0x34];
        value.extend(address.iter().zip(&request[4..20]).map(|(a, k)| a ^ k));
        let mut attribute = vec![0x00, 0x20];
        attribute.extend((value.len() as u16).to_be_bytes());
        attribute.extend(value);
        attribute
    }

    fn server(answer: bool) -> String {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        let url = format!("stun:{}", socket.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut request = [0u8; 64];
            while let Ok((length, from)) = socket.recv_from(&mut request) {
                if !answer {
                    continue;
                }
                let request = &request[..length];
                let attributes = xor_mapped(request, 1, &[203, 0, 113, 7]);
                let _ = socket.send_to(&response(request, &attributes), from);
            }
        });
        url
    }

    #[test]
    fn reports_the_address_the_server_saw() {
        let seen = observe(&server(true), Duration::from_secs(5));
        assert_eq!(seen.kind, "addresses");
        assert_eq!(seen.ips, ["203.0.113.7"]);
    }

    #[test]
    fn a_silent_server_and_no_server_are_told_apart() {
        assert_eq!(
            observe(&server(false), Duration::from_millis(300)).kind,
            "timeout"
        );
        assert_eq!(observe("", Duration::from_secs(1)).kind, "off");
        assert_eq!(
            observe("https://example.com", Duration::from_secs(1)).kind,
            "off"
        );
    }

    #[test]
    fn reads_ipv6_and_old_servers_and_ignores_other_replies() {
        let id = [7u8; 12];
        let mut request = vec![0x00, 0x01, 0x00, 0x00];
        request.extend(COOKIE);
        request.extend(id);
        let v6: Ipv6Addr = "2001:db8::5".parse().unwrap();
        // An unknown attribute of odd length stands first, padded to four bytes.
        let mut attributes = vec![0x80, 0x22, 0x00, 0x01, b'x', 0, 0, 0];
        attributes.extend(xor_mapped(&request, 2, &v6.octets()));
        assert_eq!(
            mapped(&response(&request, &attributes), &id),
            Some(v6.into())
        );
        let plain = [0x00, 0x01, 0x00, 0x08, 0, 1, 0x12, 0x34, 198, 51, 100, 9];
        assert_eq!(
            mapped(&response(&request, &plain), &id),
            Some("198.51.100.9".parse().unwrap())
        );
        assert_eq!(mapped(&response(&request, &plain), &[8; 12]), None);
        assert_eq!(mapped(&request, &id), None);
    }
}
