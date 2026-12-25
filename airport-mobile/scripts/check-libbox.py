#!/usr/bin/env python3
"""Test the prepared libbox source with mobile-generated fixtures, without a VPN.

First: CLASHNOVA_MOBILE_FIXTURES=/tmp/mobile-fixtures flutter test test/subscription_profile_test.dart
Then: python3 scripts/check-libbox.py /tmp/mobile-fixtures --platform apple
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('fixtures', type=Path)
parser.add_argument('--platform', choices=['apple', 'android'], default='apple')
args = parser.parse_args()
source = ROOT / 'build/libbox' / ('source-' + args.platform)
if not (source / 'experimental/libbox').is_dir():
    parser.error('prepare-libbox.py must be run first')
pins = json.loads((ROOT / 'native/source.json').read_text())
env = {**os.environ, 'GOTOOLCHAIN': pins['toolchain'],
       'CLASHNOVA_MOBILE_FIXTURES': str(args.fixtures.resolve())}
installed = []
try:
    for test in (ROOT / 'native/tests').glob('*_test.go'):
        target = source / 'experimental/libbox' / ('clashnova_' + test.name)
        # 独占创建，不覆盖其他测试或上游文件；只注入测试，不修改生产源码。
        with target.open('x') as output:
            output.write(test.read_text())
        installed.append(target)
    subprocess.run(['go', 'test', '-count=1', '-v',
                    '-tags', 'with_gvisor,with_quic,with_wireguard,with_utls,with_clash_api,badlinkname,tfogo_checklinkname0',
                    '-ldflags', '-checklinkname=0 -X github.com/sagernet/sing-box/constant.Version=' + pins['version'].lstrip('v'),
                    './experimental/libbox', '-run', '^TestClashNova'],
                   cwd=source, env=env, check=True)
finally:
    for path in installed:
        path.unlink()
