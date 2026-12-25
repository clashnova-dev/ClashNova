#!/bin/sh
# Builds the iOS app: lan-ffi for the iPhone and the simulator, the shared core, the interface
# bundle, the Xcode project, then xcodebuild. Needs Xcode, Ruby's xcodeproj gem, rustup's two iOS
# targets, dart (and `flutter pub get` done once in airport-mobile) and libbox
# (in airport-mobile: python3 scripts/prepare-libbox.py apple).
#
#   scripts/build_ios.sh [xcodebuild arguments..., default: a simulator build]
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
NSH_VERSION=0.11.0

# Searched upwards from here, as generate_ios_project.rb does, unless given.
find_up() {
  dir=$app
  while :; do
    [ -e "$dir/$1" ] && { echo "$dir/$1"; return; }
    [ "$dir" = / ] && return
    dir=$(dirname "$dir")
  done
}
nsh=${NSH_BIN:-$(find_up ".tools/nsh-$NSH_VERSION/bin/nsh")}
[ -x "$nsh" ] || { echo "nsh $NSH_VERSION not found: set NSH_BIN" >&2; exit 1; }

export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
"$app/scripts/build_lan_ios.sh"
dart "$app/scripts/build_core.dart"
(cd "$app" && "$nsh" build Mobile.tsx --release --out ios/nsh)
ruby "$app/scripts/generate_ios_project.rb"
[ $# -gt 0 ] || set -- -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' build
xcodebuild -project "$app/ios/ClashNova.xcodeproj" -scheme ClashNova "$@"
