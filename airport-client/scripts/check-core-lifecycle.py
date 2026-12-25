#!/usr/bin/env python3
"""Measure an isolated core's startup/RSS and verify restart after a crash.

CLASHNOVA_CORE_PATH=... python3 scripts/check-core-lifecycle.py
Only loopback traffic is used; no user configuration or system routing is changed.
"""
import concurrent.futures
import http.client
import http.server
import json
import os
from pathlib import Path
import socket
import statistics
import subprocess
import tempfile
import threading
import time


class Echo(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'ok')

    def log_message(self, *args):
        pass


def free_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        return listener.getsockname()[1]


def rss_kib(pid):
    # RSS 是进程驻留内存，不等于 Go 活跃堆；短时采样不能证明长期无泄漏。
    return int(subprocess.check_output(['ps', '-o', 'rss=', '-p', str(pid)], text=True).strip())


def main():
    binary = str(Path(os.environ['CLASHNOVA_CORE_PATH']).resolve())
    origin = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Echo)
    threading.Thread(target=origin.serve_forever, daemon=True).start()
    proxy_port = free_port()
    child = None

    def request():
        connection = http.client.HTTPConnection('127.0.0.1', proxy_port, timeout=2)
        try:
            connection.request('GET', f'http://127.0.0.1:{origin.server_port}/')
            response = connection.getresponse()
            assert response.status == 200 and response.read() == b'ok'
        finally:
            connection.close()

    try:
        with tempfile.TemporaryDirectory(prefix='clashnova-lifecycle-') as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({
                'log': {'disabled': True},
                'inbounds': [{'type': 'mixed', 'listen': '127.0.0.1', 'listen_port': proxy_port}],
                'outbounds': [{'type': 'direct', 'tag': 'direct'}],
            }))
            timings, memory, requests = [], [], 0
            for iteration in range(10):
                started = time.monotonic()
                child = subprocess.Popen([binary, 'run', '-c', str(config)],
                                         stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                while True:
                    try:
                        request()
                        break
                    except (OSError, http.client.HTTPException):
                        if child.poll() is not None or time.monotonic() - started > 5:
                            raise RuntimeError('isolated core did not become ready')
                        time.sleep(.01)
                timings.append(round((time.monotonic() - started) * 1000, 1))
                if iteration == 0:
                    memory.append(rss_kib(child.pid))
                    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                        for _ in range(10):
                            list(pool.map(lambda _: request(), range(100)))
                            requests += 100
                            memory.append(rss_kib(child.pid))
                    time.sleep(2)
                    memory.append(rss_kib(child.pid))
                # 只终止本脚本创建的内核；确认代理端口不可用后，由测试程序重启它。
                child.kill()
                child.wait(timeout=5)
                child.stderr.close()
                child = None
                try:
                    request()
                except (OSError, http.client.HTTPException):
                    pass
                else:
                    raise AssertionError('proxy remained usable after its process exited')
            print(json.dumps({
                'startup_ms': timings, 'startup_median_ms': statistics.median(timings),
                'rss_kib': {'idle': memory[0], 'sampled_peak': max(memory), 'after_load': memory[-1]},
                'successful_load_requests': requests, 'restart_after_crash_cycles': 9,
                'scope': 'macOS loopback core only; restart is test-driven, not app auto-reconnect',
            }))
    finally:
        if child is not None:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
            child.stderr.close()
        origin.shutdown()
        origin.server_close()


if __name__ == '__main__':
    main()
