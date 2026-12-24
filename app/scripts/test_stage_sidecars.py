import importlib.util
import os
import pathlib
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    "stage_sidecars", pathlib.Path(__file__).with_name("stage-sidecars.py")
)
stage_sidecars = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(stage_sidecars)


class StageSidecarsTest(unittest.TestCase):
    def test_copies_plain_names_and_keeps_the_programs_executable(self):
        with tempfile.TemporaryDirectory() as raw:
            root = pathlib.Path(raw)
            binaries = root / "binaries"
            dest = root / "bin"
            binaries.mkdir()
            target = "x86_64-unknown-linux-gnu"
            for name in stage_sidecars.PROGRAMS:
                (binaries / f"{name}-{target}").write_bytes(b"bin")
            for name in stage_sidecars.LICENSES:
                (binaries / name).write_text("license")
            stage_sidecars.BINARIES = binaries
            stage_sidecars.DEST = dest
            written = stage_sidecars.stage(target)
            self.assertEqual(
                sorted(path.name for path in written),
                [
                    "airport-core",
                    "airport-tun-service",
                    "nova-watchdog",
                    "sing-box-LICENSE",
                    "sing-box-sub",
                    "sing-box-sub-LICENSE",
                ],
            )
            if os.name != "nt":
                self.assertTrue((dest / "airport-core").stat().st_mode & 0o111)

    def test_windows_helpers_keep_the_exe_suffix(self):
        with tempfile.TemporaryDirectory() as raw:
            root = pathlib.Path(raw)
            binaries = root / "binaries"
            dest = root / "bin"
            binaries.mkdir()
            target = "x86_64-pc-windows-msvc"
            for name in stage_sidecars.PROGRAMS:
                (binaries / f"{name}-{target}.exe").write_bytes(b"bin")
            for name in stage_sidecars.LICENSES:
                (binaries / name).write_text("license")
            stage_sidecars.BINARIES = binaries
            stage_sidecars.DEST = dest
            stage_sidecars.stage(target)
            self.assertTrue((dest / "airport-core.exe").is_file())


if __name__ == "__main__":
    unittest.main()
