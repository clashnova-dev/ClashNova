"""Linux AppImage metadata shared by release preparation and package verification."""
import hashlib
import os
from pathlib import Path
import subprocess


def metadata(config, target):
    arch = target.split('-')[0]
    suffix = {'x86_64': 'amd64', 'aarch64': 'aarch64'}[arch]
    name = config['productName']
    homepage = config['bundle']['homepage'].rstrip('/')
    owner, repo = homepage.removeprefix('https://github.com/').split('/')
    update = f'gh-releases-zsync|{owner}|{repo}|latest|{name}_*_{suffix}.AppImage.zsync'
    fields = {
        'X-AppImage-Homepage': homepage,
        'X-AppImage-Name': name,
        'X-AppImage-Version': config['version'],
        'X-AppImage-Arch': arch,
        'X-AppImage-UpdateURL': homepage,
    }
    return fields, update


def prepare(config, target, directory):
    fields, update = metadata(config, target)
    name = config['productName']
    # 只替换 AppImage 的启动项，保留原有的深链协议和 deb 包的默认入口。
    schemes = config['plugins']['deep-link']['desktop']['schemes']
    desktop = directory / f'{name}.desktop'
    lines = [
        '[Desktop Entry]', f'Name={name}', 'Type=Application', 'Terminal=false',
        f'Exec={name} %U', f'StartupWMClass={name}', f'Icon={name}',
        'Categories=Utility;', 'Comment=' + config['bundle']['shortDescription'],
        'MimeType=' + ''.join(f'x-scheme-handler/{s};' for s in schemes),
        *(f'{key}={value}' for key, value in fields.items()),
    ]
    desktop.write_text('\n'.join(lines) + '\n')
    files = {f'/usr/share/applications/{desktop.name}': str(desktop.resolve())}
    return {'appimage': {'files': files}}, update


def runtime_env():
    # 留下这个打包变量会启动应用本身，而非读取 AppImage 运行时元数据。
    env = os.environ.copy()
    env.pop('APPIMAGE_EXTRACT_AND_RUN', None)
    return env


def verify(package, desktop, config, target, root):
    fields, update = metadata(config, target)
    for key, value in fields.items():
        if desktop.get(key) != value:
            raise ValueError(f'Invalid {key} in {package.name}')
    embedded = subprocess.check_output(
        [str(package), '--appimage-updateinformation'], text=True, env=runtime_env()
    )
    if embedded.strip() != update:
        raise ValueError(f'Invalid AppImage update information: {embedded!r}')
    # zsync 使用 SHA-1 指定原文件。这里只校验配对关系，更新签名继续由 Tauri 验证。
    # appimagetool 的不同版本可能写到打包工作目录或输出目录。
    sidecar = Path(str(package) + '.zsync')
    if not sidecar.is_file():
        for cwd in (root / 'src-tauri', root):
            candidate = cwd / sidecar.name
            if candidate.is_file():
                sidecar = candidate
                break
        else:
            subprocess.run(['zsyncmake', '-u', package.name, package.name],
                           cwd=package.parent, check=True)
    with sidecar.open('rb') as stream:
        header, boundary, data = stream.read(8192).partition(b'\n\n')
    if not boundary or not data or not header.startswith(b'zsync: '):
        raise ValueError('Missing zsync header or block checksums')
    headers = dict(line.split(': ', 1) for line in header.decode().splitlines())
    block = int(headers['Blocksize'])
    block_count = (package.stat().st_size + block - 1) // block
    _, weak, strong = map(int, headers['Hash-Lengths'].split(','))
    if sidecar.stat().st_size != len(header) + len(boundary) + block_count * (weak + strong):
        raise ValueError(f'Invalid zsync block table in {sidecar.name}')
    with package.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha1').hexdigest()
    if (headers.get('Filename') != package.name or headers.get('URL') != package.name
            or headers.get('Length') != str(package.stat().st_size)
            or headers.get('SHA-1') != digest):
        raise ValueError(f'{sidecar.name} does not match {package.name}')
    return sidecar
