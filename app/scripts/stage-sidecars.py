#!/usr/bin/env python3
"""Copy the prepared helper programs into the NSH app, where `nsh package` ships them.

`nsh.json` lists `assets/bin`. The helpers are built into `src-tauri/binaries` under
target-qualified names; the packaged app looks them up by the plain program name.
"""
import argparse
import os
import pathlib
import shutil
import stat
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
BINARIES = ROOT / "src-tauri" / "binaries"
# `nsh package` copies listed assets under Resources/nsh/assets, keeping the path
# relative to nsh.json. Listing `assets/bin` lands the helpers at nsh/assets/assets/bin,
# which is where the packaged app looks them up.
DEST = pathlib.Path(__file__).resolve().parents[1] / "assets" / "bin"
PROGRAMS = ("airport-core", "sing-box-sub", "airport-tun-service", "nova-watchdog")
LICENSES = ("sing-box-LICENSE", "sing-box-sub-LICENSE")


def build_watchdog(target: str) -> None:
    """Build the crash supervisor, which only this shell ships as a program of its own."""
    crate = ROOT / "crates" / "nova-core"
    subprocess.run(
        ["cargo", "build", "--locked", "--release", "--manifest-path", str(crate / "Cargo.toml"),
         "--bin", "nova-watchdog", "--target", target],
        check=True,
    )
    suffix = ".exe" if "windows" in target else ""
    BINARIES.mkdir(parents=True, exist_ok=True)
    built = crate / "target" / target / "release" / f"nova-watchdog{suffix}"
    shutil.copy2(built, BINARIES / f"nova-watchdog-{target}{suffix}")


def stage(target: str) -> list[pathlib.Path]:
    suffix = ".exe" if "windows" in target else ""
    DEST.mkdir(parents=True, exist_ok=True)
    written = []
    for name in PROGRAMS:
        source = BINARIES / f"{name}-{target}{suffix}"
        if not source.is_file():
            raise SystemExit(f"missing helper: {source}")
        dest = DEST / f"{name}{suffix}"
        shutil.copy2(source, dest)
        dest.chmod(dest.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        written.append(dest)
    for name in LICENSES:
        source = BINARIES / name
        if not source.is_file():
            raise SystemExit(f"missing license: {source}")
        dest = DEST / name
        shutil.copy2(source, dest)
        written.append(dest)
    return written


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", default=os.environ.get("TAURI_ENV_TARGET_TRIPLE", ""))
    args = parser.parse_args()
    if not args.target:
        raise SystemExit("pass --target or set TAURI_ENV_TARGET_TRIPLE")
    build_watchdog(args.target)
    for path in stage(args.target):
        print(path.relative_to(ROOT))


if __name__ == "__main__":
    main()
