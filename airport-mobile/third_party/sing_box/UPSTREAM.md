# Pinned sing_box binding fork

Source: https://pub.dev/packages/sing_box/versions/1.0.0 (QUSAD-prod/sing_box).
Dart/Kotlin/Swift binding code is copied from sing_box 1.0.0. LICENSE and THIRD_PARTY_NOTICES.md are retained. Native binary frameworks/AARs are not copied or checked in.

Local changes:

- Android Gradle, CocoaPods and SwiftPM accept the reviewed app-local native build only; no upstream precompiled-library fallback.
- `scripts/prepare-libbox.py` at the app root verifies the sing-box v1.15.0-alpha.16 source checksum, applies `native/go.mod` / `native/go.sum`, and builds with the pinned Go toolchain and gomobile version. No SHA-1 TLS compatibility flag is enabled.
- App-group runtime files are excluded from iOS backups. Config files use private permissions and first-unlock data protection.

Run `python3 scripts/prepare-libbox.py android` and/or `python3 scripts/prepare-libbox.py apple` from airport-mobile before native builds. Generated native libraries are git-ignored. Review native dependency pins and source checksums together when upgrading; do not replace binaries in the pub cache.


## ClashNova subscription extensions

The reviewed libbox build now incorporates `airport-client/core/compat_group.go`,
`socks_tls.go`, `clash_resolve.go` and `rule_cache.go` from the workspace. Both clients use the same
fallback/load-balance/URL-test implementation and Clash DNS-resolution fallback
semantics. The build script checks the exact upstream hook before changing it;
Gradle and CocoaPods verify the source hash manifest before packaging libbox.
The upstream module cache is never modified.

Mobile imports cache the full normalized subscription (nodes, groups, route and
DNS). Remote Clash YAML/text providers are expanded during import/refresh and
cached offline. MRS providers, unsupported Clash rule kinds and native endpoints
currently return explicit errors instead of silently discarding routing policy.
Existing node-only caches need one successful subscription refresh to recover
rules that older versions did not store.
