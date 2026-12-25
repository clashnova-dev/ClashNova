"""Actual packet regression; runs only in the runner's isolated Docker namespace."""
import json
import os
import socket
import subprocess
import threading

RESULTS = []
FAMILIES = [(socket.AF_INET, 'IPv4'), (socket.AF_INET6, 'IPv6')]
KINDS = [(False, 'TCP'), (True, 'UDP')]


def command(*args, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True)


def record(name, passed):
    RESULTS.append({'check': name, 'passed': passed})
    assert passed, json.dumps(RESULTS, indent=2)


def connect(family, udp, tunnel_source=False):
    sock = socket.socket(family, socket.SOCK_DGRAM if udp else socket.SOCK_STREAM)
    sock.settimeout(0.5)
    try:
        if tunnel_source:
            sock.bind(('fdfe:dcba:9876::1' if family == socket.AF_INET6 else '172.19.0.1', 0))
        sock.connect(('fd77:ca11:17::3' if family == socket.AF_INET6 else '198.18.77.3', 9090 if udp else 8080))
        return sock
    except OSError:
        sock.close()
        raise


def exchange(sock):
    try:
        sock.send(b'kill-switch-regression')
        return sock.recv(128) == b'kill-switch-regression'
    except OSError:
        return False


def probe(family, udp, tunnel_source=False):
    try:
        with connect(family, udp, tunnel_source) as sock:
            return exchange(sock)
    except OSError:
        return False


def ping(ipv6):
    return command('ping', '-6' if ipv6 else '-4', '-n', '-c', '1', '-W', '1',
                   'fd77:ca11:17::3' if ipv6 else '198.18.77.3', check=False).returncode == 0


def apply(name='guard.nft'):
    command('nft', '-f', '/fixtures/' + name)


if __name__ == '__main__':
    # 模拟断线后 socket 仍保留 TUN 源地址，但实际出口已变成物理接口。
    command('ip', 'addr', 'add', '172.19.0.1/32', 'dev', 'eth0')
    command('ip', '-6', 'addr', 'add', 'fdfe:dcba:9876::1/128', 'dev', 'eth0', 'nodad')
    # Docker 的 internal bridge 丢弃网段外源地址。仅在测试命名空间的 postrouting
    # 做 SNAT，模拟物理网络的 NAT；待测 output 链看到的仍是原始 TUN 源地址。
    subprocess.run(['nft', '-f', '-'], input='''
table ip fixture_nat {
 chain postrouting { type nat hook postrouting priority srcnat;
  ip saddr 172.19.0.1 snat to 198.18.77.2
 }
}
table ip6 fixture_nat {
 chain postrouting { type nat hook postrouting priority srcnat;
  ip6 saddr fdfe:dcba:9876::1 snat to fd77:ca11:17::2
 }
}
''', text=True, check=True, capture_output=True)
    persistent = []
    for family, label in FAMILIES:
        for udp, kind in KINDS:
            for source in [False, True]:
                name = f'{label} {kind}' + (' retained TUN source' if source else '')
                record('baseline ' + name, probe(family, udp, source))
                sock = connect(family, udp, source)
                assert exchange(sock)
                persistent.append((name, sock))
    record('baseline ICMPv4', ping(False))
    record('baseline ICMPv6', ping(True))
    apply()  # nft 进程已经退出，内核规则必须仍然生效。
    for family, label in FAMILIES:
        for udp, kind in KINDS:
            for source in [False, True]:
                record(f'blocked new {label} {kind} source={source}', not probe(family, udp, source))
    for name, sock in persistent:
        record('blocked existing ' + name, not exchange(sock))
        sock.close()
    record('blocked ICMPv4 echo', not ping(False))
    record('blocked ICMPv6 echo', not ping(True))

    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    address = listener.getsockname()

    def local_echo():
        with listener:
            conn, _ = listener.accept()
            with conn:
                conn.sendall(conn.recv(128))

    threading.Thread(target=local_echo, daemon=True).start()
    with socket.create_connection(address, timeout=1) as local:
        record('loopback remains reachable', exchange(local))

    pid = os.fork()
    if pid == 0:
        os.setgid(47653)
        os._exit(0 if all(probe(f, udp) for f, _ in FAMILIES for udp, _ in KINDS) else 1)
    _, status = os.waitpid(pid, 0)
    record('core group remains reachable in both families', status == 0)

    # 同一个源地址只有在指定虚拟接口上才允许，不因旧 socket 状态放行物理出口。
    command('ip', 'link', 'set', 'eth0', 'name', 'clashnova0')
    for family, label in FAMILIES:
        for udp, kind in KINDS:
            record(f'TUN interface allows {label} {kind}', probe(family, udp, True))
    command('ip', 'link', 'set', 'clashnova0', 'name', 'eth0')
    for family, label in FAMILIES:
        record(f'route fallback blocks old TUN source {label}', not probe(family, True, True))

    # nft 的整批事务失败后，旧规则必须继续阻断。
    broken = open('/fixtures/guard.nft').read() + '\nadd rule inet airport_tun_guard missing_chain counter\n'
    result = subprocess.run(['nft', '-f', '-'], input=broken, capture_output=True, text=True)
    record('invalid replacement rejected', result.returncode != 0)
    for family, label in FAMILIES:
        record(f'old guard survives rejected replacement {label}', not probe(family, True))

    apply('guard-bypass.nft')
    for family, label in FAMILIES:
        for udp, kind in KINDS:
            record(f'explicit bypass allows {label} {kind}', probe(family, udp))
    apply()
    for family, label in FAMILIES:
        record(f'removing bypass blocks {label}', not probe(family, True))
    # 显式解除是恢复直连的唯一测试动作。
    command('nft', 'delete', 'table', 'inet', 'airport_tun_guard')
    for family, label in FAMILIES:
        for udp, kind in KINDS:
            record(f'explicit release restores {label} {kind}', probe(family, udp))
    print(json.dumps({'passed': len(RESULTS), 'results': RESULTS}, indent=2))
