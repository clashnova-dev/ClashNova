# ClashNova 原生版（NSH，迁移中）

用 [NSH](https://nsh.dev/) 重写的桌面端界面，样式和布局照现行版本复刻。侧栏的八个页面和帮助页都已接上功能；
实际连接还没有实测过。现行客户端仍是上一层目录里的 Tauri 版本，逐项进度见
[功能迁移矩阵](../docs/nsh/migration-matrix.md)。

## 前置

- NSH 命令行 0.11.0（[安装说明](https://nsh.dev/docs/installation/)）
- Rust 1.97 或更高
- 在 `airport-client/` 执行过 `pnpm install`（界面复用了现有的 TypeScript 库）
- 在 `airport-client/` 执行过 `pnpm prepare:sidecars`（内核与订阅转换器）

## 命令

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

## 结构

| 位置 | 内容 |
|---|---|
| `App.tsx`、`src/` | 界面。`src/native.ts` 是唯一引用原生扩展的模块 |
| `theme.json`、`nsh.json` | 颜色、字号、圆角，取自 `../src/styles/_tokens.scss` |
| `src/icons/` | Lucide 图标（ISC），在 `airport-client/` 执行 `node app/scripts/gen-icons.mjs` 生成 |
| `ext/clashnova-native/` | 原生扩展，只做薄封装 |
| `../crates/nova-core/` | 与宿主无关的 Rust 核心，Tauri 版同样在用 |
| `../src/lib/`、`../src/i18n/` | 两个版本共用的 TypeScript 库与词条 |

## 注意

- 迁移期间应用标识是 `dev.airport.client.nsh`，数据目录与已安装的客户端分开。
- 打包前先准备内置程序，再复制进应用目录：`python ../scripts/prepare-sidecars.py`、`python ../scripts/prepare-tun-service.py`、`python scripts/stage-sidecars.py --target <目标三元组>`，把 `../app-icon.png` 复制为本目录的 `icon.png`，然后在本目录执行 `nsh package --target macos|windows|linux`。内置程序在包里位于 `nsh/assets/assets/bin`（`nsh.json` 列的路径原样放在 `nsh/assets` 下）。调试构建仍从 `../src-tauri/binaries/` 找这些程序。
- 只在 macOS 上跑过；Windows 和 Linux 没有编译过。
- macOS（Apple 芯片）安装包打出过并核对了内置程序、协议声明和临时签名；打包版本身没有启动过。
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
