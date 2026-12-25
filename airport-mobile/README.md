<div align="center">

<img src="assets/icon/icon.png" width="116" alt="ClashNova" />

<h1>ClashNova Mobile</h1>

<p>
  <b>An iOS &amp; Android proxy client built on <a href="https://sing-box.sagernet.org/">sing-box</a> (libbox), written in Flutter.</b><br/>
  Import a Clash, sing-box or universal subscription and you're connected — nothing runs on a server.
</p>

<p>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/License-GPL--3.0-2f6fed?style=flat-square"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/iOS%20·%20Android-5b6472?style=flat-square">
  <img alt="Flutter" src="https://img.shields.io/badge/Flutter-02569B?style=flat-square&logo=flutter&logoColor=white">
  <img alt="sing-box core" src="https://img.shields.io/badge/core-sing--box-7d56f4?style=flat-square">
  <a href="https://x.com/ClashNova2048"><img alt="Follow on X" src="https://img.shields.io/badge/Follow-%40ClashNova2048-000000?style=flat-square&logo=x&logoColor=white"></a>
  <a href="https://t.me/clash_nova_x"><img alt="Telegram" src="https://img.shields.io/badge/Telegram-%40clash__nova__x-26A5E4?style=flat-square&logo=telegram&logoColor=white"></a>
</p>

<p>
  <b>English</b> ·
  <a href="docs/i18n/README.zh-CN.md">简体中文</a> ·
  <a href="docs/i18n/README.de.md">Deutsch</a> ·
  <a href="docs/i18n/README.fr.md">Français</a> ·
  <a href="docs/i18n/README.ja.md">日本語</a> ·
  <a href="docs/i18n/README.ko.md">한국어</a> ·
  <a href="docs/i18n/README.ru.md">Русский</a>
</p>

<img src="docs/screenshots/home-light.png" width="232" alt="Home (light)" />
<img src="docs/screenshots/home-dark.png" width="232" alt="Home (dark)" />
<img src="docs/screenshots/nodes.png" width="232" alt="Nodes" />

</div>

## ✨ Features

**Subscriptions.** Three formats are parsed into nodes on the device:

- **Clash** YAML (`proxies:`) — converted in-app, covering ss / vmess / vless / trojan / hysteria2 / tuic / socks / http, the ws and grpc transports, and tls / reality / utls.
- **sing-box** JSON — its `outbounds` and `endpoints` are used directly.
- **Universal** — base64 or line-separated share links (vmess, vless, trojan, ss, hysteria2, tuic, and so on).

Each subscription can be refreshed, copied, or deleted; the card shows the node count and last-updated time, and any node type that can't be recognized is skipped without affecting the rest.

**Nodes.** Search by name, region, or protocol and sort by latency. *Test* runs a TCP handshake against every node — with a progress indicator you can interrupt — and grades the result green (≤100 ms), yellow (≤300 ms), or red, with *Timeout* for anything unreachable. Choose a node by hand, or leave it on automatic selection (the core's `urltest` group picks the fastest).

**Connection & routing.** The system VPN runs through a Network Extension (Packet Tunnel) on iOS and `VpnService` on Android. Switch routing between **rule**, **global**, and **direct** while connected (wired to the core's clash mode). A live connections list (each one closable), the core's live log, and up/down speed are all available.

**Interface.** Light / dark / follow-system themes, and seven languages — Simplified Chinese, English, 日本語, 한국어, Deutsch, Français, Русский — switched in Settings and applied immediately.

## 📸 Screenshots

| Nodes | Subscriptions | Settings | Help |
| :-: | :-: | :-: | :-: |
| <img src="docs/screenshots/nodes.png" width="190"> | <img src="docs/screenshots/subscriptions.png" width="190"> | <img src="docs/screenshots/settings.png" width="190"> | <img src="docs/screenshots/help.png" width="190"> |

| Add subscription | Language | Home (light) | Home (dark) |
| :-: | :-: | :-: | :-: |
| <img src="docs/screenshots/add-subscription.png" width="190"> | <img src="docs/screenshots/language.png" width="190"> | <img src="docs/screenshots/home-light.png" width="190"> | <img src="docs/screenshots/home-dark.png" width="190"> |

## 🛠️ Building

You'll need Flutter (the version is pinned by the `sdk` constraint in [pubspec.yaml](pubspec.yaml)) and the toolchain for each target platform.

```sh
flutter pub get
flutter run --dart-define-from-file=.env                                               # debug on a connected device
flutter build apk --release --dart-define-from-file=.env                               # Android：arm64-v8a、armeabi-v7a、x86_64 各一份
flutter build appbundle --release --dart-define-from-file=.env                         # Play 商店推荐，按设备下发单架构
flutter build ipa --release --dart-define-from-file=.env --export-method development   # iOS
```

体积主要来自每套 ABI 一份 `libbox.so`（约 55–60MB）。仓库里的发布构建会把 arm64-v8a、armeabi-v7a、x86_64 分开打包，不合成一个安装包。

### Configuration (.env)

Build options are injected with `--dart-define-from-file`, from a `.env` file in the project root (ignored by `.gitignore`):

```
ENABLE_LOGIN=false   # when false, the account login screen is hidden
BASE_URL=            # optional backend URL; leave empty to run as a standalone subscription client
```

Left at these defaults, the app is a self-contained subscription client. The defaults live in [lib/env.dart](lib/env.dart).

### iOS

The iOS VPN is provided by a Network Extension, so it **runs only on a real device** (the simulator runs the UI alone). A first build to a device needs:

- a paid Apple Developer account;
- signing configured for both the `Runner` and `PacketTunnel` targets in Xcode's *Signing & Capabilities*, with App Groups and Network Extensions enabled;
- the App Group `group.dev.airport.airportMobile` and the extension bundle id `dev.airport.airportMobile.PacketTunnel` (see [lib/core/sing_box_core.dart](lib/core/sing_box_core.dart)).

On the first connection, iOS asks to add the VPN configuration — allow it.

### Android

Use `flutter run -d <device>` or install the release APK. The first connection triggers the system VPN authorization prompt; allow it.

## 🗂️ Project layout

```
lib/
  main.dart            startup, MaterialApp, theme and locale, the login gate
  app_state.dart       state hub (subscriptions / nodes / connection / latency / routing mode / persistence)
  env.dart             build-time config (ENABLE_LOGIN / BASE_URL)
  i18n.dart, i18n/     message catalogs
  theme.dart           light and dark design tokens
  widgets.dart         shared widgets (cards, dialogs, dropdowns, pills, ...)
  core/
    sing_box_core.dart         sing_box plugin wrapper (connect / state / log / latency / clash mode)
    subscription_parser.dart   Clash / sing-box / universal parsing
  pages/               the individual pages (home / nodes / subscriptions / connections / logs / settings / help / login)
```

Outbound traffic is forwarded by the on-device sing-box core. The node test is a direct TCP handshake — it reflects server reachability and latency, not full throughput through the proxy.

## 📄 License

GPL-3.0 — see [LICENSE](LICENSE). The project links sing-box (libbox), which is GPL-3.0, so distributions must follow the same license and make the corresponding source and notices available.
