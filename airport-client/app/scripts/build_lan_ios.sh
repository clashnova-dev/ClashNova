#!/bin/sh
# Builds lan-ffi, which the Swift host links, for the iPhone and the simulator. Run before
# generate_ios_project.rb, and again after the Rust code changes. Needs rustup's two iOS targets.
set -eu
cd "$(dirname "$0")/../../lan-ffi"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
export IPHONEOS_DEPLOYMENT_TARGET=15.0
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  cargo build --release --locked --target "$target" "$@"
done
