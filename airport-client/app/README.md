# ClashNova 原生版（NSH，迁移中）

用 [NSH](https://nsh.dev/) 重写的客户端，桌面端和手机端是同一个工程，界面各自照现行版本复刻：桌面照上一层目录里的
Tauri 版，手机照 `../../airport-mobile` 里的 Flutter 版。两者共用 `nsh.json`（名称、版本号、权限）和 `theme.json`。

| 平台 | 入口 | 打包 | 验证到哪一步 |
|---|---|---|---|
| macOS | `App.tsx` | `nsh package --target macos` | 界面用例；本机和流水线都打出过安装包，没启动过 |
| Windows | `App.tsx` | `nsh package --target windows` | 还没打出过包：流水线在编译发布运行器时被取消 |
| Linux | `App.tsx` | `nsh package --target linux` | 流水线打出过包，没运行过 |
| Android | `Mobile.tsx` | `scripts/build_android.sh` | 界面用例；模拟器上能导入订阅、连接、断开；真机上没测过连接 |
| iOS | `Mobile.tsx` | `scripts/build_ios.sh` | 界面用例；只在模拟器跑过，真机包能编出；没测过连接 |

桌面端侧栏的八个页面和帮助页都已接上功能，逐项进度见 [功能迁移矩阵](../docs/nsh/migration-matrix.md)。
现行客户端仍是 Tauri 版和 Flutter 版。

## 前置

- NSH 命令行 0.11.0（[安装说明](https://nsh.dev/docs/installation/)）
- Rust 1.97 或更高
- 在 `airport-client/` 执行过 `pnpm install`（界面复用了现有的 TypeScript 库）
- 在 `airport-client/` 执行过 `pnpm prepare:sidecars`（内核与订阅转换器，只有桌面端用）

## 桌面端

在本目录执行：

```bash
nsh run
```

```bash
nsh check
```

```bash
CLASHNOVA_CONFIG_DIR="$(mktemp -d)" nsh test
```

界面测试用替身代替原生层；指定临时目录是为了在替身漏掉某个接口、调用落到真实原生层时不碰本机数据。

纯逻辑部分另有 `node:test` 用例，在 `airport-client/` 执行 `node --test --experimental-strip-types tests/*.test.ts`。

首次构建要联网：`airport-client/.cargo/config.toml` 把依赖源换成了 rsproxy 镜像。编译产物在 `target/`，可达数 GB。

## 手机端

手机宿主是 `android/` 和 `ios/` 两个原生工程，界面嵌在里面；VPN 服务和内核库沿用 `airport-mobile` 的原生代码。

额外前置：

- NSH 命令行和嵌入运行库放在仓库的 `.tools/nsh-0.11.0/`、`.tools/nsh-embed-0.11.0/`，均不入库。
- Flutter（提供 Dart 编译器），在 `airport-mobile/` 执行过 `flutter pub get`。
- Rust 1.100.1 及手机编译目标；iOS 还要 Xcode 和 Ruby 的 `xcodeproj` 库，Android 还要 SDK 和 NDK。
- 在 `airport-mobile/` 构建过内核库：`python3 scripts/prepare-libbox.py android`（或 `apple`）。

在本目录执行：

```bash
scripts/build_android.sh
```

```bash
scripts/build_ios.sh
```

热更新（调试版宿主才支持）先在本目录起服务：

```bash
nsh dev Mobile.tsx --server-only --port 8790 --host 127.0.0.1
```

iOS 模拟器：

```bash
SIMCTL_CHILD_NSH_DEV_SERVER=ws://127.0.0.1:8790/ws xcrun simctl launch booted dev.airport.airportMobile.nsh
```

Android 设备（先 `adb reverse tcp:8790 tcp:8790`）：

```bash
adb shell am start -n dev.airport.airport_mobile.nsh/dev.airport.nsh.MainActivity --es nsh_dev_server ws://127.0.0.1:8790/ws
```

类型检查和用例就是上面的 `nsh check`、`nsh test`，一次覆盖两个入口；跑之前先编译共用内核
（`dart scripts/build_core.dart`），否则缺 `mobile/core/core.gen.js`。

### 现状

- 页面：首页、订阅、节点、链式代理、连接、日志、规则集、局域网（配对、会话、同步、扫码）、设置、网络设置、关于、帮助，
  以及 Android 的分应用代理和应用更新。账户登录与套餐暂缓。
- VPN 连接两端都已接线。安卓模拟器上能连上、能断开（测试节点是假的，没验证代理流量）；两端都没在真机上连过。
- 局域网与 Flutter 版的配对和同步没有验证通过。
- 应用更新沿用原版的发布源（`ClashNova-Mobile`），拿到的会是 Flutter 版安装包；发布新版前要换成自己的发布源和应用标识。
- 订阅解析和配置生成用的是 `airport-mobile/lib/core` 的 Dart 代码，编译成 JavaScript；桌面端用的是 `../src/lib/`，两边各一套。
- 应用标识沿用各自现行应用再加 `.nsh`（Android `dev.airport.airport_mobile.nsh`，iOS `dev.airport.airportMobile.nsh`），
  订阅和设置与 Flutter 版分开存，读不到原版的偏好。
- 苹果端原生输入框不支持字距，键入的文字比原版略紧；下拉刷新是系统样式。

## 打包（GitHub 流水线）

`.github/workflows/nsh.yml`，只能手动触发。`only` 可选 `all`（默认）、`desktop`、`android`、`ios`：

```bash
gh workflow run nsh.yml --ref nsh -f only=all
```

| 产物 | 签名 |
|---|---|
| macOS DMG（arm64、x86_64） | 临时签名（`--sign -`） |
| Windows 安装包、Linux DEB 和 AppImage | 无 |
| Android（arm64-v8a、armeabi-v7a） | 每次运行临时生成的测试密钥：能安装，不能用于发布，两次运行的包不能互相覆盖安装 |
| iOS | 未签名的 `.ipa`，用开发者团队证书重新签名后才能装到设备 |

## 结构

| 位置 | 内容 |
|---|---|
| `App.tsx`、`src/` | 桌面界面。`src/native.ts` 是唯一引用原生扩展的模块 |
| `Mobile.tsx`、`mobile/` | 手机界面、手机端用例，以及给共用内核用的 Dart 入口（`mobile/dart/`） |
| `android/`、`ios/` | 手机宿主工程 |
| `scripts/` | 构建与生成脚本 |
| `theme.json`、`nsh.json` | 两端共用。桌面颜色取自 `../src/styles/_tokens.scss`，手机独有的取自 `airport-mobile/lib/theme.dart` |
| `src/icons/`、`mobile/icons/` | Lucide 图标（ISC），分别由 `scripts/gen-icons.mjs`、`scripts/export_icons.swift` 生成 |
| `ext/clashnova-native/` | 桌面原生扩展，只做薄封装 |
| `../crates/nova-core/` | 与宿主无关的 Rust 核心，Tauri 版同样在用 |
| `../lan-service/`、`../lan-ffi/` | 局域网传输库，以及手机端用的 C/JNI 接口 |
| `../src/lib/`、`../src/i18n/` | 桌面两个版本共用的 TypeScript 库与词条 |

## 注意

- 迁移期间应用标识是 `dev.airport.client.nsh`，数据目录与已安装的客户端分开。
- 打包前先准备内置程序，再复制进应用目录：`python ../scripts/prepare-sidecars.py`、`python ../scripts/prepare-tun-service.py`、`python scripts/stage-sidecars.py --target <目标三元组>`，把 `../app-icon.png` 复制为本目录的 `icon.png`，然后在本目录执行 `nsh package --target macos|windows|linux`。内置程序在包里位于 `nsh/assets/bin`（`nsh.json` 列的路径原样放在 `nsh/assets` 下）。调试构建仍从 `../src-tauri/binaries/` 找这些程序。
- 桌面端只在 macOS 上跑过界面用例，打包版本身在三个系统上都没有启动过。
- macOS（Apple 芯片）安装包打出过并核对了内置程序、协议声明和临时签名。
- 局域网端口：应用标识还带 `.nsh` 时（打包版也是）用 53318，避开已安装客户端的 53317。调试时设置 `CLASHNOVA_CONFIG_DIR`，
  数据和接收的文件都落在该目录下。
- 暂缓：账户登录与套餐。现行发布版本来就用 `VITE_ENABLE_LOGIN=false` 关掉了它，新版目前与发布版一致。
- Windows 悬浮网速窗只在模拟环境里测过：任务栏上方的置顶和拖动要在真机上看。旧版记下的窗口位置不沿用。
- 导入码链接要向账户服务器兑换，服务器地址在构建时用 `VITE_DEFAULT_SERVER` 给出（同原版）。
- 崩溃后拉起并重连靠 `nova-watchdog`（只在发布构建里启动），打包脚本会一起编译。
- WebRTC 检测改为客户端自己向 STUN 服务器发 UDP 请求，判定沿用原版；它不代表浏览器自身的策略。
  服务器可在构建时用 `VITE_WEBRTC_STUN_URL` 指定（同原版）。

## 应用更新

检查、下载、校验和安装在 `ext/clashnova-native/src/updates.rs`，清单和签名的判定、应用替换用 NSH 的更新库；
下载走自己的请求，保留原版的“经代理检查和下载”、镜像地址和自定义清单地址（后两项和原版一样只存在设置文件里）。

现在 `nsh.json` 里没有更新来源，应用内会提示“当前安装包没有配置更新来源”。发布前要加上：

```json
"updater": {
  "url": "https://<下载站>/latest-nsh.json",
  "publicKey": "<nsh keygen 生成的公钥>",
  "source": "runtime"
}
```

- 密钥用 `nsh keygen` 生成，私钥自己保管，不要进仓库。旧版 Tauri 的签名密钥和清单格式在这里用不了。
- 清单不能叫 `latest.json`（旧版更新器读的就是这个名字）。用 `nsh update-manifest --key <私钥> ...` 生成后，
  把它改名为 `latest-nsh.json`；签名文件名固定是 `latest.json.sig`，保持原名放在旁边。
- 没有在真实安装包上走过一次更新。

## 从旧版升级

- 原版会把原先只在网页缓存里的偏好写进原生设置文件（`../src/lib/preference-mirror.ts`）。
  切换前要先把带这项改动的原版发给用户，直接从更早版本升级只能接到旧的或默认的偏好。
- 新版首次启动接过语言、主题、接管方式、路由模式、节点与链路选择和当前订阅。
- 旧版的开机自启项只在新版改用原应用标识后接管，开发构建不动它。
