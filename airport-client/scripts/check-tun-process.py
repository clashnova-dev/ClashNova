#!/usr/bin/env python3
"""Run real Linux TUN/process routing checks inside an isolated Docker network.

Build the core for Linux first, then set CLASHNOVA_LINUX_CORE_PATH to that binary.
Requires Docker and the local python:3.12-slim image. Host routing is untouched.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import uuid


def docker(*args, check=True):
    return subprocess.run(['docker', *args], text=True, capture_output=True, check=check)


def main():
    binary = Path(os.environ['CLASHNOVA_LINUX_CORE_PATH']).resolve()
    name = 'clashnova-tun-' + uuid.uuid4().hex[:10]
    origin, client = name + '-origin', name + '-client'
    with tempfile.TemporaryDirectory(prefix=name) as directory:
        root = Path(directory)
        shutil.copy2(binary, root / 'core')
        try:
            docker('network', 'create', '--internal', name)
            server = '''import socket, threading, http.server
threading.Thread(target=http.server.HTTPServer(('0.0.0.0', 8080), http.server.SimpleHTTPRequestHandler).serve_forever, daemon=True).start()
udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.bind(('0.0.0.0', 8081))
while True:
    data, sender = udp.recvfrom(4096)
    udp.sendto(data, sender)
'''
            docker('run', '-d', '--name', origin, '--network', name, 'python:3.12-slim',
                   'python', '-c', server)
            address = json.loads(docker('inspect', origin).stdout)[0]['NetworkSettings']['Networks'][name]['IPAddress']
            (root / 'config.json').write_text(json.dumps({
                'log': {'level': 'debug'},
                'inbounds': [{'type': 'tun', 'tag': 'tun', 'interface_name': 'cn-test',
                              'address': ['172.19.77.1/30'], 'auto_route': True,
                              'strict_route': True, 'route_address': [address + '/32']}],
                'outbounds': [{'type': 'direct', 'tag': 'direct', 'bind_interface': 'eth0'}],
                'route': {'find_process': True, 'default_interface': 'eth0', 'rules': [
                    {'process_name': ['blockedpython'], 'action': 'reject'},
                    {'process_name': ['python3.12'], 'outbound': 'direct'},
                    {'action': 'reject'},
                ]},
            }))
            docker('run', '-d', '--name', client, '--network', name, '--cap-add', 'NET_ADMIN',
                   '--device', '/dev/net/tun', '-v', f'{directory}:/fixture:ro',
                   'python:3.12-slim', 'sleep', '120')
            docker('exec', client, 'cp', '/usr/local/bin/python3.12', '/tmp/blockedpython')
            probe = f'import urllib.request; r=urllib.request.urlopen("http://{address}:8080", timeout=2); assert r.status==200; r.read()'
            udp_probe = f'import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.settimeout(1); s.sendto(b"fixture",("{address}",8081)); assert s.recv(4096)==b"fixture"; s.close()'
            # 没有 TUN 时两种进程都能访问，避免把目标服务未启动误判成分流成功。
            for _ in range(30):
                if docker('exec', client, 'python', '-c', probe, check=False).returncode == 0:
                    break
                time.sleep(.1)
            else:
                raise AssertionError('origin did not start')
            docker('exec', client, '/tmp/blockedpython', '-c', probe)
            docker('exec', client, '/tmp/blockedpython', '-c', udp_probe)
            docker('exec', '-d', client, 'sh', '-c', '/fixture/core run -c /fixture/config.json >/tmp/core.log 2>&1')
            for _ in range(50):
                log = docker('exec', client, 'cat', '/tmp/core.log').stdout
                if 'sing-box started' in log:
                    break
                if 'FATAL' in log:
                    raise AssertionError(log)
                time.sleep(.1)
            else:
                raise AssertionError(log)
            for _ in range(3):
                for request in (probe, udp_probe):
                    docker('exec', client, '/usr/local/bin/python3.12', '-c', request)
                    blocked = docker('exec', client, '/tmp/blockedpython', '-c', request, check=False)
                    assert blocked.returncode != 0, 'blocked process escaped TUN routing'
            # 仅断开测试容器的网卡，保持同一个内核进程；恢复后不能丢失分流策略。
            client_address = json.loads(docker('inspect', client).stdout)[0]['NetworkSettings']['Networks'][name]['IPAddress']
            docker('network', 'disconnect', name, client)
            assert docker('exec', client, 'python', '-c', probe, check=False).returncode != 0
            docker('network', 'connect', '--ip', client_address, name, client)
            restored = time.monotonic()
            for _ in range(10):
                if docker('exec', client, 'python', '-c', probe, check=False).returncode == 0:
                    break
                time.sleep(.1)
            else:
                raise AssertionError('core did not recover after its interface returned')
            recovery_ms = round((time.monotonic() - restored) * 1000)
            docker('exec', client, 'python', '-c', udp_probe)
            for request in (probe, udp_probe):
                assert docker('exec', client, '/tmp/blockedpython', '-c', request, check=False).returncode != 0
            log = docker('exec', client, 'cat', '/tmp/core.log').stdout
            assert 'inbound/tun[tun]' in log and 'blockedpython' in log and 'python3.12' in log, log
            print(json.dumps({'tun': 'passed', 'stack': 'sing-box default',
                              'process_allow_and_reject_rounds': 3,
                              'transport': ['TCP', 'UDP'], 'interface_recovery_ms': recovery_ms,
                              'scope': 'Linux Docker; real TUN and process lookup, no host network changes'}))
        finally:
            docker('rm', '-f', client, origin, check=False)
            docker('network', 'rm', name, check=False)


if __name__ == '__main__':
    main()
