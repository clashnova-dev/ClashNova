"""Run with Python 3 + Cargo + Docker; never changes the host firewall or proxy.
Uses an internal Docker network, CAP_NET_ADMIN only inside disposable containers,
and production-generated rules. Optional argument: JSON report output path.
"""
from pathlib import Path
import os
import subprocess
import argparse
import tempfile
import time
import uuid

BASE = Path(__file__).resolve().parent
CLIENT = BASE.parent.parent
NAME = 'clashnova-ks-test-' + uuid.uuid4().hex[:8]
IMAGE = NAME + ':local'
SERVER, TESTER = NAME + '-server', NAME + '-client'


def docker(*args, timeout=30):
    result = subprocess.run(['docker', *args], text=True, capture_output=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('report', nargs='?', type=Path, help='JSON report output path')
args = parser.parse_args()

network_created = False
try:
    with tempfile.TemporaryDirectory(prefix='clashnova-ks-fixtures-') as directory:
        env = {**os.environ, 'CLASHNOVA_GUARD_FIXTURES': directory}
        subprocess.run(['cargo', 'test', '--manifest-path', str(CLIENT / 'tun-service/Cargo.toml'),
                        '--bin', 'airport-tun-service', 'export_guard_packet_fixtures',
                        '--', '--ignored'], env=env, check=True)
        docker('build', '-t', IMAGE, str(BASE), timeout=300)
        docker('network', 'create', '--internal', '--ipv6', '--subnet', '198.18.77.0/24',
               '--subnet', 'fd77:ca11:17::/64', NAME)
        network_created = True
        docker('run', '-d', '--name', SERVER, '--network', NAME,
               '--ip', '198.18.77.3', '--ip6', 'fd77:ca11:17::3',
               '-v', f'{BASE}:/audit:ro', IMAGE, 'python', '/audit/server.py')
        for _ in range(50):
            if 'ready' in docker('logs', SERVER):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError('Echo fixture did not start')
        report = docker('run', '--rm', '--name', TESTER, '--network', NAME,
                        '--ip', '198.18.77.2', '--ip6', 'fd77:ca11:17::2', '--cap-add', 'NET_ADMIN',
                        '-v', f'{BASE}:/audit:ro', '-v', f'{directory}:/fixtures:ro',
                        IMAGE, 'python', '/audit/client.py', timeout=90)
        if args.report:
            args.report.write_text(report)
        print(report)
finally:
    for container in [TESTER, SERVER]:
        subprocess.run(['docker', 'rm', '-f', container], capture_output=True, timeout=15)
    if network_created:
        subprocess.run(['docker', 'network', 'rm', NAME], capture_output=True, timeout=15)
    subprocess.run(['docker', 'image', 'rm', IMAGE], capture_output=True, timeout=15)
