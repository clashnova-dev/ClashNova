//! Device discovery (LAN-001).
//!
//! LocalSend discovers peers over UDP multicast, not mDNS. To survive a machine with several
//! interfaces and a proxy TUN, the announce goes out **per physical interface**
//! (`set_multicast_if_v4` plus binding that interface's source address) and the multicast group
//! is joined on **every usable interface**. Otherwise the datagram leaves through the OS default
//! interface only, where sing-box's TUN or default route swallows it and it never reaches the
//! physical LAN at all (see sections 4.1 and 11 of the design doc).
//! A 5-second replay covers lost packets and peers that come up later. This is best-effort and
//! in the clear; where multicast is unavailable it degrades to adding a device by hand or to
//! HTTP register.

use crate::error::Result;
use crate::protocol::{DeviceInfo, MulticastAnnounce};
use crate::transport::{Discovered, DiscoverySink};
use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::sync::oneshot;

/// LocalSend's multicast address. It sits in 224.0.0.0/24 (link-local multicast) because some
/// Android devices refuse other groups, and because link-local multicast on macOS usually works
/// without the multicast entitlement.
pub const MULTICAST_ADDR: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 167);
/// The multicast port, 53317 by default, the same as the HTTP port.
pub const MULTICAST_PORT: u16 = crate::protocol::DEFAULT_PORT;

/// How often the announce is replayed: it covers lost packets and peers that come up after us.
const ANNOUNCE_INTERVAL: Duration = Duration::from_secs(5);

/// A local interface address this machine can reach the LAN directly on.
#[derive(Debug, Clone)]
pub struct LocalInterface {
    pub name: String,
    pub ipv4: Ipv4Addr,
}

/// Enumerates the IPv4 addresses of physical interfaces fit for direct LAN use: private, and
/// not loopback.
///
/// Multicast is sent and received on these only, so a discovery datagram never ends up inside
/// the TUN or looping through the proxy (section 11 of the design doc).
/// Note that a TUN interface (172.19.0.1, say) is a private address too. The basic filter here is
/// private-and-not-loopback, and virtual or tunnel interfaces are excluded by name on top of it.
/// Should a virtual interface slip through, sending per interface only costs one harmless extra
/// datagram: the physical interface still puts the announce on the LAN.
pub fn usable_interfaces() -> Result<Vec<LocalInterface>> {
    let mut out = Vec::new();
    for iface in if_addrs::get_if_addrs()? {
        if iface.is_loopback() {
            continue;
        }
        if is_virtual_iface(&iface.name) {
            continue;
        }
        if let IpAddr::V4(ip) = iface.ip() {
            if ip.is_private() {
                out.push(LocalInterface {
                    name: iface.name,
                    ipv4: ip,
                });
            }
        }
    }
    Ok(out)
}

/// Excludes the usual virtual, tunnel and proxy interfaces by name. Best-effort: the naming is
/// not consistent across platforms.
fn is_virtual_iface(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    const VIRTUAL_PREFIXES: &[&str] = &[
        "utun", // macOS WireGuard/sing-box TUN, VPN
        "tun",  // TUN in general
        "tap",  // TAP in general
        "awdl", // Apple Wireless Direct Link
        "llw",  // Apple low-latency WLAN
        "gif",
        "stf",    // a macOS tunnel
        "bridge", // bridges, Docker's and a VM's included
        "vmnet",
        "vnic",      // VMware, VMs
        "vboxnet",   // VirtualBox host-only
        "wg",        // WireGuard
        "zt",        // ZeroTier
        "tailscale", // Tailscale
        "docker",
        "veth", // containers
        "sing", // the TUN sing-box names itself, on some platforms
        // Windows friendly names (on Windows if_addrs returns the adapter's friendly name, spaces
        // and all). Excluding the usual virtual, VPN and VM adapters keeps us from scanning their
        // /24 for nothing and from pushing probe traffic into a tunnel. Windows machines carry a
        // lot of virtual adapters, and this is one of the things that drains power and stutters.
        "wintun",    // WinTun, the Windows TUN of sing-box and WireGuard
        "wireguard", // "WireGuard Tunnel"
        "openvpn",   // OpenVPN
        "vmware",    // "VMware Network Adapter VMnetX"
        "virtualbox",
        "hyper-v", // "Hyper-V Virtual Ethernet Adapter"
        "wsl",     // "vEthernet (WSL)" is caught by veth; this is the backstop
    ];
    VIRTUAL_PREFIXES.iter().any(|p| n.starts_with(p))
}

/// The UDP multicast discovery beacon (LAN-001).
///
/// On start it broadcasts our announce once per interface, then keeps listening for the peers'.
/// Each one that arrives is pushed onto the discovery channel, and when the peer asked for it
/// (`announce=true`) our own details go back as a unicast reply, which covers the case where we
/// came up first and the peer only later. The announce is replayed every [`ANNOUNCE_INTERVAL`].
pub struct Beacon {
    announce: MulticastAnnounce,
    ifaces: Vec<Ipv4Addr>,
    shutdown: Option<oneshot::Sender<()>>,
    join: tokio::task::JoinHandle<()>,
}

impl Beacon {
    pub async fn start(local: DeviceInfo, sink: DiscoverySink) -> Result<Self> {
        let recv_sock = Arc::new(bind_multicast()?);
        let ifaces: Vec<Ipv4Addr> = usable_interfaces()
            .unwrap_or_default()
            .into_iter()
            .map(|i| i.ipv4)
            .collect();
        if ifaces.is_empty() {
            log::warn!("未发现可用物理网卡，组播发现可能不可用，请改用手动添加");
        } else {
            log::info!("组播发现网卡: {ifaces:?}");
        }

        let local_fingerprint = local.fingerprint.clone();
        let announce = MulticastAnnounce {
            device: local,
            announce: true,
        };
        let announce_bytes = serde_json::to_vec(&announce).unwrap_or_default();
        let reply_bytes = {
            let mut reply = announce.clone();
            reply.announce = false; // a unicast reply asks for no answer, or the two of us storm
            serde_json::to_vec(&reply).unwrap_or_default()
        };

        // Broadcast once, right away, on every interface.
        send_announce_all(&ifaces, &announce_bytes);

        let (tx, mut rx) = oneshot::channel::<()>();
        let recv = recv_sock.clone();
        let task_ifaces = ifaces.clone();
        let join = tokio::spawn(async move {
            // Take ownership of recv_sock so the socket outlives nothing: it stays open for as
            // long as this task does.
            let _keepalive = recv_sock;
            let mut buf = vec![0u8; 64 * 1024];
            let mut ticker = tokio::time::interval(ANNOUNCE_INTERVAL);
            ticker.tick().await; // eat the immediate first tick: start already broadcast
            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    _ = ticker.tick() => {
                        send_announce_all(&task_ifaces, &announce_bytes);
                    }
                    res = recv.recv_from(&mut buf) => {
                        let Ok((n, src)) = res else { continue; };
                        let Ok(msg) = serde_json::from_slice::<MulticastAnnounce>(&buf[..n]) else {
                            continue;
                        };
                        // Ignore the datagrams we sent ourselves.
                        if msg.device.fingerprint == local_fingerprint {
                            continue;
                        }
                        let port = msg.device.port.unwrap_or(MULTICAST_PORT);
                        let _ = sink.send(Discovered {
                            info: msg.device.clone(),
                            addr: SocketAddr::new(src.ip(), port),
                        });
                        // Answer a peer that asked for a reply, as unicast with announce=false
                        // so the two of us do not storm the group.
                        if msg.announce && !reply_bytes.is_empty() {
                            let _ = recv.send_to(&reply_bytes, src).await;
                        }
                    }
                }
            }
        });

        Ok(Self {
            announce,
            ifaces,
            shutdown: Some(tx),
            join,
        })
    }

    /// Broadcasts our announce again on demand, once per interface.
    pub async fn announce(&self) -> Result<()> {
        let bytes = serde_json::to_vec(&self.announce)?;
        send_announce_all(&self.ifaces, &bytes);
        Ok(())
    }

    /// Stops listening and releases the multicast socket.
    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        let _ = self.join.await;
    }
}

/// Multicasts the announce once per physical interface. Setting the multicast egress explicitly
/// and binding the source address for each one is what makes the datagram actually leave through
/// the physical LAN port instead of being swallowed by the TUN or the default route.
fn send_announce_all(ifaces: &[Ipv4Addr], bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    let group = SockAddr::from(SocketAddr::from((MULTICAST_ADDR, MULTICAST_PORT)));
    if ifaces.is_empty() {
        // With no interface enumerated, fall back to one send over the OS default.
        if let Ok(sock) = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)) {
            let _ = sock.send_to(bytes, &group);
        }
        return;
    }
    for ip in ifaces {
        if let Err(e) = send_on_iface(*ip, bytes, &group) {
            log::debug!("网卡 {ip} 组播发送失败: {e}");
        }
    }
}

/// Sends one multicast datagram on a given interface.
fn send_on_iface(ip: Ipv4Addr, bytes: &[u8], group: &SockAddr) -> std::io::Result<()> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    sock.set_reuse_address(true)?;
    sock.set_multicast_if_v4(&ip)?;
    // Bind to that interface's IP so the source address is right: it is what the peer replies
    // and connects back to.
    sock.bind(&SockAddr::from(SocketAddr::from((ip, 0))))?;
    sock.send_to(bytes, group)?;
    Ok(())
}

/// Binds the receiving multicast socket: address and port reuse, the group joined on every
/// usable interface, and loopback on.
fn bind_multicast() -> Result<UdpSocket> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    sock.set_reuse_address(true)?;
    #[cfg(unix)]
    sock.set_reuse_port(true)?;
    let bind_addr = SocketAddr::from((Ipv4Addr::UNSPECIFIED, MULTICAST_PORT));
    sock.bind(&SockAddr::from(bind_addr))?;

    // Join the group on every usable physical interface. UNSPECIFIED would have the OS pick one,
    // and the TUN usually wins that pick.
    let ifaces = usable_interfaces().unwrap_or_default();
    let mut joined = 0usize;
    for iface in &ifaces {
        match sock.join_multicast_v4(&MULTICAST_ADDR, &iface.ipv4) {
            Ok(()) => joined += 1,
            Err(e) => log::debug!("网卡 {} 加入组播失败: {e}", iface.ipv4),
        }
    }
    if joined == 0 {
        // If not one interface joined, fall back to UNSPECIFIED and let the OS choose: no worse
        // than it used to be.
        let _ = sock.join_multicast_v4(&MULTICAST_ADDR, &Ipv4Addr::UNSPECIFIED);
    }

    sock.set_multicast_loop_v4(true)?;
    sock.set_nonblocking(true)?;
    let std_sock: std::net::UdpSocket = sock.into();
    Ok(UdpSocket::from_std(std_sock)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_ifaces_are_excluded() {
        assert!(is_virtual_iface("utun4"));
        assert!(is_virtual_iface("tun0"));
        assert!(is_virtual_iface("awdl0"));
        assert!(is_virtual_iface("bridge100"));
        assert!(is_virtual_iface("vboxnet0"));
        assert!(!is_virtual_iface("en0"));
        assert!(!is_virtual_iface("eth0"));
        assert!(!is_virtual_iface("wlan0"));
    }

    #[test]
    fn usable_interfaces_does_not_error() {
        // The result depends on the host, so this only asserts it neither panics nor errors.
        let _ = usable_interfaces().expect("enumerate interfaces");
    }
}
