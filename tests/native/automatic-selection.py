"""Real-core URLTest regression. Loopback only; no system proxy or TUN changes."""
import http.server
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

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        time.sleep(.02)  # Ensure a positive millisecond history for loopback probes.
        self.send_response(204)
        self.end_headers()
    def log_message(self, *args):
        pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
with socket.socket() as reservation:
    reservation.bind(('127.0.0.1', 0))
    api = reservation.getsockname()[1]
secret = 'local-regression-only'
config = {
    'log': {'disabled': True},
    'outbounds': [
        {'type': 'direct', 'tag': 'first'}, {'type': 'direct', 'tag': 'second'},
        {'type': 'urltest', 'tag': '__airport_auto__', 'outbounds': ['first', 'second'],
         'url': f'http://127.0.0.1:{server.server_port}/generate_204', 'interval': '3m'},
    ],
    'route': {'final': '__airport_auto__'},
    'experimental': {'clash_api': {'external_controller': f'127.0.0.1:{api}', 'secret': secret}},
}
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    with tempfile.TemporaryDirectory() as directory:
        path = pathlib.Path(directory) / 'config.json'
        path.write_text(json.dumps(config))
        path.chmod(0o600)
        process = subprocess.Popen([binary, 'run', '-c', str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                   creationflags=subprocess.CREATE_NO_WINDOW if system == 'Windows' else 0)
        try:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(process.stderr.read().decode())
                request = urllib.request.Request(f'http://127.0.0.1:{api}/proxies', headers={'Authorization': 'Bearer ' + secret})
                try:
                    with opener.open(request, timeout=1) as response:
                        proxies = json.load(response)['proxies']
                    if all(proxies[tag]['history'] for tag in ('first', 'second')):
                        break
                except OSError:
                    pass
                time.sleep(.05)
            else:
                raise AssertionError('URLTest did not populate both node histories')
            assert set(proxies['__airport_auto__']['all']) == {'first', 'second'}
            assert proxies['__airport_auto__']['now'] in ('first', 'second')
            assert all(proxies[tag]['history'][-1]['delay'] > 0 for tag in ('first', 'second'))
            print('PASS: real core automatically reports positive latency for both URLTest members')
        finally:
            process.terminate()
            process.wait(timeout=5)
finally:
    server.shutdown()
    server.server_close()
