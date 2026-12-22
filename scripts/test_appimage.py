import configparser
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import appimage


class AppImageTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = json.loads((Path(__file__).parents[1] / 'src-tauri/tauri.conf.json').read_text())
        self.config['version'] = '9.8.7'

    def test_architecture_version_and_deep_links(self):
        for arch, suffix in [('x86_64', 'amd64'), ('aarch64', 'aarch64')]:
            with self.subTest(arch=arch):
                overlay, update = appimage.prepare(self.config, arch + '-unknown-linux-gnu', self.root)
                desktop = configparser.ConfigParser(interpolation=None)
                desktop.read(overlay['appimage']['files']['/usr/share/applications/ClashNova.desktop'])
                entry = desktop['Desktop Entry']
                self.assertEqual(entry['X-AppImage-Version'], '9.8.7')
                self.assertEqual(entry['X-AppImage-Arch'], arch)
                self.assertIn('x-scheme-handler/clashnova;', entry['MimeType'])
                self.assertEqual(update, 'gh-releases-zsync|clashnova-dev|ClashNova|latest|ClashNova_*_' + suffix + '.AppImage.zsync')

    def test_sidecar_in_working_directory_must_match_final_package(self):
        target = 'x86_64-unknown-linux-gnu'
        fields, update = appimage.metadata(self.config, target)
        package = self.root / 'bundle/ClashNova_9.8.7_amd64.AppImage'
        package.parent.mkdir()
        package.write_bytes(b'fixture')
        sidecar = self.root / (package.name + '.zsync')
        header = (f'zsync: 0.6.2\nFilename: {package.name}\nURL: {package.name}\n'
                  f'Length: 7\nBlocksize: 2048\nHash-Lengths: 2,2,4\n'
                  f'SHA-1: {hashlib.sha1(package.read_bytes()).hexdigest()}\n\n')
        sidecar.write_bytes(header.encode() + bytes(6))
        with patch('appimage.subprocess.check_output', return_value=update + '\n'):
            args = (package, fields, self.config, target, self.root)
            self.assertEqual(appimage.verify(*args), sidecar)
            package.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'does not match'):
                appimage.verify(*args)
            sidecar.write_bytes(header.encode() + bytes(5))
            with self.assertRaisesRegex(ValueError, 'block table'):
                appimage.verify(*args)


if __name__ == '__main__':
    unittest.main()
