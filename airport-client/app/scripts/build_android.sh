#!/bin/sh
# Builds the Android app: the NSH embed SDK and the interface bundle into the project, lan-ffi for
# each ABI, then Gradle. Needs rustup's Android targets, the NDK, and, in airport-mobile,
# build/libbox/libbox.aar (python3 scripts/prepare-libbox.py android).
#
#   scripts/build_android.sh [gradle task, default assembleDebug] [gradle options...]
#
# Needs dart (and `flutter pub get` done once in airport-mobile) to compile the shared core.
#
# ABIS selects the ABIs, "arm64-v8a" by default.
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
client=$(dirname "$app")
NSH_VERSION=0.11.0

# Searched upwards from here, as ios/generate_ios_project.rb does, unless given.
find_up() {
  dir=$app
  while :; do
    [ -e "$dir/$1" ] && { echo "$dir/$1"; return; }
    [ "$dir" = / ] && return
    dir=$(dirname "$dir")
  done
}
embed=${NSH_EMBED_DIR:-$(find_up ".tools/nsh-embed-$NSH_VERSION/android/nsh-embed-android")}
[ -f "$embed/nsh.aar" ] || { echo "NSH embed SDK not found: set NSH_EMBED_DIR to the unpacked nsh-embed-android" >&2; exit 1; }
nsh=${NSH_BIN:-$(find_up ".tools/nsh-$NSH_VERSION/bin/nsh")}
[ -x "$nsh" ] || { echo "nsh $NSH_VERSION not found: set NSH_BIN" >&2; exit 1; }

sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
ndk=${ANDROID_NDK_ROOT:-$(ls -d "$sdk"/ndk/* | sort -V | tail -1)}
export ANDROID_HOME="$sdk" ANDROID_NDK_ROOT="$ndk" ANDROID_NDK_HOME="$ndk"
toolchain=$(ls -d "$ndk"/toolchains/llvm/prebuilt/* | head -1)/bin

project=$app/android
mkdir -p "$project/app/libs"
cp "$embed/nsh.aar" "$embed/nsh-dev.aar" "$project/app/libs/"

export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
dart "$app/scripts/build_core.dart"
(cd "$app" && "$nsh" build Mobile.tsx --release --out android/app/src/main/assets/nsh)

ABIS=${ABIS:-arm64-v8a}
rm -rf "$project/app/src/main/jniLibs"
for abi in $ABIS; do
  case $abi in
    arm64-v8a) target=aarch64-linux-android; clang=aarch64-linux-android26-clang ;;
    armeabi-v7a) target=armv7-linux-androideabi; clang=armv7a-linux-androideabi26-clang ;;
    x86_64) target=x86_64-linux-android; clang=x86_64-linux-android26-clang ;;
    *) echo "Unknown ABI: $abi" >&2; exit 1 ;;
  esac
  env_target=$(echo "$target" | tr - _)
  upper=$(echo "$env_target" | tr a-z A-Z)
  (cd "$client/lan-ffi" && env \
    "CC_$env_target=$toolchain/$clang" "CXX_$env_target=$toolchain/$clang++" "AR_$env_target=$toolchain/llvm-ar" \
    "CARGO_TARGET_${upper}_LINKER=$toolchain/$clang" \
    cargo rustc --release --locked --lib --crate-type cdylib --target "$target")
  mkdir -p "$project/app/src/main/jniLibs/$abi"
  cp "$client/lan-ffi/target/$target/release/libnova_lan.so" "$project/app/src/main/jniLibs/$abi/"
done

task=${1:-assembleDebug}
[ $# -gt 0 ] && shift
printf 'sdk.dir=%s\n' "$sdk" > "$project/local.properties"
"$project/gradlew" -p "$project" "$task" "-PairportIncludeAbis=$(echo $ABIS | tr ' ' ,)" "$@"
