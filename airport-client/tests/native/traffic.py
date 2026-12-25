"""Loopback regression: /traffic must include transfers absent from /connections.
Uses the packaged sing-box core; never changes system proxy or TUN settings.
"""
import json
import os
import pathlib
import platform
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request

root = pathlib.Path(__file__).resolve().parents[2]
arch = 'aarch64' if platform.machine().lower() in ('arm64', 'aarch64') else 'x86_64'
system = platform.system()
target = arch + {'Darwin': '-apple-darwin', 'Linux': '-unknown-linux-gnu', 'Windows': '-pc-windows-msvc'}[system]
binary = os.environ.get('AIRPORT_TEST_CORE', str(root / 'src-tauri' / 'binaries' / ('airport-core-' + target + ('.exe' if system == 'Windows' else ''))))

def free_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        return listener.getsockname()[1]

proxy, api = free_port(), free_port()
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
secret = 'loopback-regression-only'
def request(path):
    return opener.open(urllib.request.Request(f'http://127.0.0.1:{api}{path}', headers={'Authorization': 'Bearer ' + secret}), timeout=5)
def snapshot():
    with request('/connections') as response:
        return json.load(response)

with socket.socket() as server, tempfile.TemporaryDirectory() as directory:
    server.bind(('127.0.0.1', 0))
    server.listen()
    server.settimeout(5)
    payload = b'x' * (1024 * 1024)
    def send():
        peer, _ = server.accept()
        with peer:
            peer.sendall(payload)
    config = {'log': {'disabled': True}, 'inbounds': [{'type': 'mixed', 'listen': '127.0.0.1', 'listen_port': proxy}], 'outbounds': [{'type': 'direct', 'tag': 'direct'}], 'route': {'final': 'direct'}, 'experimental': {'clash_api': {'external_controller': f'127.0.0.1:{api}', 'secret': secret}}}
    path = pathlib.Path(directory) / 'config.json'
    path.write_text(json.dumps(config))
    process = subprocess.Popen([binary, 'run', '-c', str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                before = snapshot()
                break
            except OSError:
                time.sleep(.03)
        else:
            raise AssertionError('core did not become ready')
        with request('/traffic') as traffic:
            json.loads(traffic.readline())  # Subscriber baseline established before transfer.
            worker = threading.Thread(target=send, daemon=True)
            worker.start()
            with socket.create_connection(('127.0.0.1', proxy), timeout=3) as client:
                client.sendall(f'CONNECT 127.0.0.1:{server.getsockname()[1]} HTTP/1.1\r\nHost: localhost\r\n\r\n'.encode())
                response = b''
                while b'\r\n\r\n' not in response:
                    chunk = client.recv(4096)
                    assert chunk, 'proxy closed before CONNECT response'
                    response += chunk
                header, body = response.split(b'\r\n\r\n', 1)
                assert b'200' in header
                received = len(body)
                while True:
                    chunk = client.recv(65536)
                    if not chunk:
                        break
                    received += len(chunk)
            worker.join(timeout=5)
            frames = [json.loads(traffic.readline()) for _ in range(2)]
            after = snapshot()
            assert received == len(payload)
            assert not before.get('connections') and not after.get('connections')
            assert after['downloadTotal'] - before['downloadTotal'] == len(payload)
            assert sum(frame['down'] for frame in frames) == len(payload)
            print('PASS: 1 MiB short transfer absent from active connections is fully counted by sing-box /traffic')
    finally:
        process.terminate()
        process.wait(timeout=5)
