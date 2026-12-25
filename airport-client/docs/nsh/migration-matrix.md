# NSH 迁移：功能迁移矩阵

盘点基于 `master` 的 `107e383`（桌面端 0.1.14）。前端部分来自静态阅读，没有运行应用。

列说明：**复用方式** 中“原样复用”指代码不改直接用，“适配”指逻辑保留、换调用方式，“重写”指按 NSH 重新实现。
**测试** 指现有可沿用的自动化测试或原型验证结果。**状态**：未开始 / 进行中 / 原生层已下沉（`nova-core` 里可用，NSH 界面未做） / 已接入（界面和接口都接上了，还没实际验证） / 完成。

## 应用框架

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 主窗口、自绘标题栏、关闭即隐藏 | layout/header、stores/window.ts、lib.rs | 窗口接口、CloseRequested 拦截 | `Window`、`closeOnPress`、`hide()` | 重写 | macOS 红绿灯留位；Windows/Linux 自绘按钮 | 原型：关窗转隐藏（macOS）；标题栏有 macOS 截图对照 | 进行中：标题栏、红绿灯留位、关闭即隐藏已做；其他平台的窗口按钮未实测 |
| 窗口尺寸与位置记忆 | stores/window.ts、window-state 插件 | `mainWindow` 设置 | `nsh.json` `window.restoreBounds` | 适配 | 无 | 打包版里待实测 | 已接入 |
| 侧边栏导航（8 项） | layout/sidebar、SidebarNav.vue | 无 | TSX | 重写 | 按语言缩小字号已照原算法实现 | NSH 无头测试；macOS 截图对照 | 完成 |
| 单实例、二次启动唤起 | lib.rs（single-instance 插件） | 无 | `singleInstance`、`Application.on("secondInstance")` | 适配 | 无 | 未验证 | 已接入 |
| 深链接 clashnova / clash / clashmeta | lib/deep-link.ts、stores/subscriptions.ts | deep-link 插件 | `schemes`、`UrlScheme.on`、导入确认框 | 解析库原样复用，确认流程重写 | macOS 安装包里的协议声明已核对；Windows、Linux 未打包验证 | node 测试；界面用例 | 已接入 |
| 开机自启 | stores/settings.ts | autostart 插件 | `Application.setLaunchAtLogin` | 适配 | 旧自启项要清理，避免启动两次 | 仅接口 + 单测 | 已接入；旧版自启项在改用原应用标识后接管，未在真机验证 |
| 多语言（7 种） | i18n/*、stores/i18n.ts | 原生错误以键传递 | 直接引用 `i18n/index.ts` | 原样复用 | `nsh.json` 已声明 `locales`；无 Collator、PluralRules、DisplayNames；选择暂存在 NSH `Storage` | node 测试 | 完成 |
| 主题（系统/浅色/深色） | stores/ui.ts | matchMedia | NSH 主题令牌与外观 | 重写 | 无 | macOS 深色截图 | 完成 |
| 确认框、应用内提示、系统通知 | ConfirmationHost、NotificationHost、notifications.rs | `send_desktop_notification` | `Dialog`、`Toast`、`Notifications` | 界面重写，队列逻辑复用 | macOS 系统通知要求签名应用包 | NSH 无头测试；macOS 截图对照 | 确认框、提示条完成；系统通知已接入（macOS 要签名后才能验证） |
| 界面偏好持久化 | 各 store 的 persist（localStorage）、settings_store.rs | `get_client_setting`、`set_client_setting` | 原生设置文件 | 适配，且**需要过渡版本先导出**（见文末） | 三个平台的 WebView 存储位置不同 | Rust 测试 + 单测 + 界面用例 | 已做：原版持续写入原生设置文件，新版首启接过（账户地址与邮箱随账户功能暂缓；旧值仍留在设置文件里）；过渡版本尚未发布 |

## 系统集成

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 托盘图标、菜单、状态 | tray.rs、stores/connection.ts | `sync_tray`；`tray://action` | `Tray.set`（菜单由 TSX 生成） | 重写 | Linux 支持情况待验证 | 仅接口 | 已接入 |
| 托盘实时网速 | tray_speed.rs、tray.rs | `sync_tray` 的 `showTraySpeed` | 采集下沉；macOS 用托盘标题 | 采集复用，展示重写 | Windows 托盘没有标题，另开悬浮窗 | 无 | 已接入（macOS 标题与悬浮提示） |
| Windows 悬浮网速窗 | speed_window.rs、speed/* | `connection_traffic`、speed-window.json | `Window`（无边框、透明、置顶、可拖动）；每 5 秒经 `nova_core::window_raise` 压回任务栏上方；位置记在应用存储里 | 重写；速率格式与原版共用 `lib/speed-rate.ts` | 仅 Windows；未在 Windows 上编译和运行过 | 界面用例（模拟 Windows） | 已接入 |
| 全局快捷键（3 项，可录制） | shortcuts.rs、ShortcutSettings.vue | `load_shortcuts`、`save_shortcuts`、`set_shortcut_recording` | `GlobalShortcut`、`ShortcutInput` | 适配：键名格式要转换，沿用 shortcuts.json | 无 | 原型：macOS 注册成功 | 已接入 |
| TUN 特权服务安装、卸载、状态 | tun_service.rs、tun-service/ | `tun_service_status`、`install_tun_service`、`uninstall_tun_service` | tun-service 原样链接，安装逻辑下沉 | 复用，程序定位改为应用包内 | 三平台提权安装都要实测 | Rust 测试；原型可链接 | 已接入；安装与实际连接未实测 |
| 应用自动更新 | app_update.rs、stores/update.ts | `check_app_update`、updater 插件 | NSH updater，含过渡方案 | 重写 | AppImage 增量更新要另行处理 | Rust 单测 + 界面用例 | 已实现检查、下载、校验、安装、重启；发布前要配置公钥和清单地址；真实安装包上的替换未验证 |
| 日志目录、打开链接 | lib.rs、external_url.rs | `log_directory`、`open_log_directory`、`open_external` | `nova-core` 与 `openPath` | 复用 | 无 | Rust 测试 | 完成 |

## 连接核心

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 连接状态机 | connection.rs、contracts/ | `connection://state` | `nova-core::connection` | 原样复用 | 无 | Rust 契约测试 | 完成 |
| 内核启停、守护、崩溃恢复 | lib.rs、watchdog.rs、recovery.rs | `connect`、`disconnect`、`set_connection_mode`、`connection_state`、`take_crash_recovery`；`connection://state`、`connection://progress` | 下沉到 `nova-core`，事件出口由宿主注入 | 适配 | 无 | Rust 测试 | 完成：看门狗下沉到 `nova-core`，NSH 版另带 `nova-watchdog` 程序；打包版崩溃拉起尚未实测 |
| 系统代理与冲突诊断 | lib.rs（Windows 注册表）、unix_proxy.rs、proxy_conflict.rs | `proxy_diagnostics` | `nova-core` | 原样复用 | 三平台实现不同 | Rust 测试 | 已接入 |
| 端口占用检查与释放 | port_reclaim.rs | `inspect_proxy_port`、`release_proxy_port` | `nova-core` | 原样复用 | 三平台实现不同 | Rust 测试 | 已接入 |
| 网络设置、DNS、TUN 参数 | network_settings.rs、tun.rs、mode_switch.rs | `load_network_settings`、`save_network_settings` | `nova-core` | 原样复用 | 自动重定向仅 Linux | Rust 测试 | 已接入 |
| DNS 缓存刷新 | dns_repair.rs | `flush_dns_cache` | `nova-core` | 原样复用 | 三平台命令不同 | Rust 测试 | 已接入 |
| sing-box 配置生成 | stores/connection.ts、lib/profiles.ts 等 | `save_profile`、`mirror_profile`、`clear_profile` | TS 库直接引用，store 改为信号 | 库复用，编排重写 | 无 | node 测试 | 完成 |

## 首页

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 连接/断开/取消、当前节点、接管方式与路由切换 | pages/overview、stores/connection.ts、chain.ts | `connect`、`disconnect`、`set_connection_mode`、`select_node` | TSX 页面 | 重写 | 无 | 无 | 已接入；实际连接未实测 |
| 实时速度、60 秒折线、累计流量 | TrafficCard.vue、connections.rs | `connection_traffic`、`set_connection_watch` | `Plot`（`linear` 曲线） | 采集复用 | 窗口不可见时停止轮询要改用窗口事件 | 原型：图表通过 | 已接入 |
| 订阅用量与有效期 | pages/overview、lib/subscription-info.ts | 无 | TSX | 库复用 | 无 | node 测试 | 完成 |
| 出口 IP 与归属地 | ExitInfo.vue、network_info.rs | `get_exit_info` | `nova-core` 与 TSX | 复用；国家名要自带对照表 | 运行时没有 `Intl.DisplayNames` | 无 | 完成 |

## 节点

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 节点列表、搜索、排序、选择、键盘导航 | pages/nodes、VirtualList.vue | `select_node`、`mirror_profile` | `List`（虚拟化） | 重写 | 排序不按语言环境 | 原型：5000 行通过 | 完成 |
| 延迟与速度测试、自动选择 | stores/probe.ts、probe.rs、network_info.rs | `begin_probe`、`probe_delay`、`probe_speed`、`probe_speed_up`、`end_probe`、`probe_node`、`get_auto_selection`、`select_node`；`probe://speed`、`probe://speed-up` | `nova-core` 与事件桥 | 复用 | 无 | Rust、node 测试 | 已接入 |
| 链式代理（含拖拽排序） | pages/nodes、stores/chain.ts、lib/profile-routing.ts | 无 | TSX 拖拽 | 库复用，交互重写 | 无 | node 测试 | 完成 |
| 节点 TLS 设置 | NodeTlsDialog.vue、lib/node-tls.ts | `validate_subscription`、`save_subscriptions` | `Dialog` | 库复用 | 无 | node 测试 | 完成 |

## 订阅

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 下载（UA、重定向限制、用量头） | lib.rs | `fetch_subscription`、`fetch_subscription_details` | `nova-core::subscriptions` | 原样复用 | 无 | Rust 测试 | 完成 |
| Provider 缓存与 MRS 解码 | provider_cache.rs | `fetch_provider` | `nova-core::subscriptions` | 原样复用 | 无 | Rust 测试 | 完成 |
| 链接转换与内核预检 | conversion.rs、subscription_validation.rs | `convert_subscription`、`validate_subscription` | `nova-core` | 原样复用 | 无 | Rust 测试 | 完成 |
| 订阅列表与原文存取 | lib.rs、subscription_sources.rs | `load_subscriptions`、`save_subscriptions` | `nova-core` | 原样复用 | 数据目录不变 | Rust 测试；NSH 无头测试（文件读写用替身） | 完成 |
| 各客户端格式解析 | lib/subscription-*、clash-* | 无 | TSX 层直接引用 | 原样复用 | 需要 `structuredClone` 垫片；原生错误要还原成字符串（预检剔除坏节点依赖它） | node 测试；NSH 无头测试走内核与转换器通过 | 完成 |
| 添加订阅（链接或本地文件） | AppDialogs.vue、stores/subscriptions.ts | `fetch_subscription_details`、`convert_subscription`、`validate_subscription`、`fetch_provider` | `app/src/components/AddSubscriptionDialog.tsx` | 解析复用，界面重写 | 选本地文件用 `Picker`，未实测 | NSH 无头测试、node 测试 | 完成（账户相关除外） |
| 订阅卡片、启用、更新、删除、二维码、定时更新 | pages/subscriptions、components/Profile*、stores/subscriptions.ts | 同上几行 | `app/src/pages/Subscriptions.tsx`、`components/`、`uqr` | 界面重写 | 无 | NSH 无头测试；macOS 截图对照 | 完成 |
| 源文件编辑器 | CodeEditor.vue、ProfileEditor.vue | 无 | NSH `Editor` | 替换 | 无 | NSH 无头测试；macOS 截图对照 | 完成 |
| 局域网配置同步 | LanSyncDialog.vue、useLanSyncResponder.ts | `lan_sync_pull`、`lan_respond_sync`；`lan://sync` | 随局域网模块 | 适配 | 无 | 无 | 完成 |

## 连接与规则

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 应用与连接视图、搜索、筛选、关闭连接 | pages/connections、connections.rs | `list_connections`、`close_connections` | 采集下沉；`DataTable` / `List` | 采集复用，表格重写 | 无 | Rust、node 测试 | 完成 |
| 应用图标 | AppIcon.vue、app_icons.rs | `application_icon` | 原生返回图片字节，`Image` 显示 | 复用 | 三平台取图标方式不同 | 无 | 完成 |
| 应用网络策略 | app_policies.rs | `set_application_policy` | `nova-core` | 复用 | 无 | Rust 测试 | 完成 |
| 规则查看器（分页、搜索、筛选） | pages/rules、lib/rule-viewer.ts | 无 | TSX | 库复用 | 无 | node 测试 | 完成 |
| 订阅规则编辑、自定义规则集 | ProfileRulesDialog、CustomRuleSets、custom_rules.rs | `import_custom_rules` | `nova-core` 与 TSX | 复用 | 原生文件框 | Rust、node 测试 | 完成 |

## 日志

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 日志列表、跟随、筛选、搜索、复制、导出 | pages/logs、lib/log-viewer.ts、stores/logs.ts | `read_logs` | `List`、`Clipboard`、保存对话框 | 库复用 | 无 | node 测试 | 完成 |

## 网络检测

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 网络质量检测与评分 | NetworkQuality.vue、useNetworkQuality.ts | `begin_probe` 一组、`probe_unlock` | TSX 与 `nova-core` | 复用 | 无 | node 测试 | 完成 |
| 解锁检测 | UnlockCheck.vue、unlock.rs | `probe_unlock`、`unlock_check`、`unlock_cancel` | `nova-core` | 复用 | 无 | Rust 测试 | 完成 |
| 网络体检与修复 | pages/network-check、network_info.rs | `network_check`、`flush_dns_cache` | `nova-core` 与 TSX | 复用 | 无 | node、Rust 测试 | 完成 |
| WebRTC 泄漏检测 | lib/webrtc-check.ts | 浏览器 `RTCPeerConnection` | `nova_core::stun` 自发 STUN 请求（IPv4、IPv6） | 采集重写，判定原样复用 | 测的是本进程的 UDP 出口，与浏览器行为不完全等同（页面已说明） | 本机假服务器单元测试；界面用例；判定逻辑有 node 测试 | 已接入 |
| 网速测试仪表盘 | SpeedTestDialog.vue、SpeedGauge.vue | `probe_speed`、`probe_speed_up` 及事件 | 画布或动画 | 重写 | 无 | 无 | 完成 |
| 质量报告导出 PNG | lib/quality-report.ts、quality_report.rs | `save_quality_report` | 离屏画布与保存对话框 | 绘制改写 | 无头测试里离屏画布不可用 | 无 | 完成 |

## 局域网传输

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 发现、配对、会话、设置 | pages/lan、lan_transfer.rs、lan-service/ | `lan_start`、`lan_stop`、`lan_get_local_device`、`lan_get_settings`、`lan_update_settings`、`lan_refresh_devices`、`lan_scan_subnet`、`lan_add_manual_device`、`lan_list_trusted`、`lan_pair`、`lan_unpair`、`lan_respond_pair`、`lan_get_conversation`；`lan://devices`、`lan://pair` | lan-service 原样链接，适配层重写为原生扩展 | 服务复用 | Windows 要防火墙规则 | Rust 测试；原型可链接 | 完成（macOS，对本机模拟对端实测） |
| 文件与文本传输、进度、暂停续传 | 同上 | `lan_send_files`、`lan_send_text`、`lan_respond_incoming`、`lan_pause_transfer`、`lan_resume_transfer`、`lan_cancel_transfer`、`lan_list_transfers`、`lan_get_history`、`lan_clear_history`、`lan_pick_files`、`lan_pick_save_directory`；`lan://incoming`、`lan://transfer`、`lan://progress`、`lan://text` | 同上 | 服务复用 | 无 | Rust 测试 | 完成；大文件进度与暂停续传未实测 |
| 右键菜单、剪贴板文件、打开与定位、删除 | 同上 | `lan_open_path`、`lan_reveal_path`、`lan_delete_file`、`lan_copy_file_to_clipboard`、`lan_clipboard_files`、`get_lan_addresses` | `Menu.popup` 与原生扩展 | 复用 | 剪贴板文件是平台专有代码 | Rust 测试 | 完成；剪贴板文件、打开与定位未实测 |
| 我的二维码 | MyQrDialog.vue | `lan_get_local_device` | uqr | 复用 | SVG 渲染待验证 | 无 | 完成 |

## 设置、帮助与账户

| 功能 | 原实现 | 原接口与事件 | NSH 对应 | 复用方式 | 平台差异 | 测试 | 状态 |
|---|---|---|---|---|---|---|---|
| 设置页各分页 | pages/settings、components/settings/* | 网络设置、诊断、设置读写等命令 | TSX | 重写 | 无 | 无 | 完成 |
| 帮助页 | pages/help、help-content.ts | 无 | TSX，内容直接引用 | 内容复用 | 正文只有中英两套 | 无 | 完成 |
| 账户登录与套餐（构建时开启） | pages/login、stores/account.ts、lib/authenticated-api.ts | `/api/v1/app/*`、`session` 设置 | TSX 与 `fetch` | 库复用 | 构建开关要换成 NSH 的方式 | node 测试 | 暂缓（2026-12-25 按要求；现行发布版用 `VITE_ENABLE_LOGIN=false` 关闭此功能） |

## 升级时必须处理的事

这几项不做，老用户升级后会丢设置或出现重复行为：

1. **界面偏好原先只在 WebView 的 localStorage 里。** 节点选择、链路与链组、路由模式、国内直连与去广告开关、接管方式、语言、主题、节点排序、测速并发、网速开关、账户服务地址与邮箱都是如此，原生版读不到。本分支的 Tauri 版已改为同时写进原生设置文件，切换前要先把它发给用户。
2. **订阅和网络设置**本来就在原生文件里，沿用原目录即可。
3. **开发期间**用单独的应用标识和数据目录（`.nsh` 后缀），正式发布时改回 `dev.airport.client`。
4. **开机自启项**已做接管（仅在新版改用原应用标识后生效）；**URL 协议**随安装包声明；**Windows 防火墙规则**没有做（见下节）。
5. **更新通道**的过渡方案见 [feasibility.md](feasibility.md)。

## 换宿主后要另想办法的

- **构建期变量**（`VITE_*`）：界面脚本读的项目链接、连通性检测地址、规则集镜像在 NSH 下取默认值（发布版用的也是这些值）；服务器地址和 STUN 地址在编译扩展库时读取。自建部署要改前几项的话需要替代方案。
- **Windows 防火墙规则**：原版写在 NSIS 安装钩子里。框架的安装器只装给当前用户、不提权，加不了规则。TUN 模式开放局域网的规则仍由特权服务添加；系统代理模式开放局域网、局域网传输要靠系统弹出的放行提示（未在 Windows 上验证）。

## 现有版本里发现的问题

- 局域网页面删除一条**自己发出的文件**记录，会把硬盘上的源文件一起删掉（`lan_delete_file` 收到的 `savePath` 就是源文件路径，直接删除，不进废纸篓）。确认框写的是“删除这条记录和原文件？”。已决定修改，修复在分支 `fix/lan-delete-sent`（尚未合并）：只有本机接收到的文件随记录删除。NSH 版按修复后的行为实现。
- 局域网会话按“秒”记时间，同一秒内的消息按随机 id 排序，先后可能颠倒。两个版本同样如此（`lan-service/src/storage.rs`），未改。
- Windows 安装时添加的两条防火墙放行规则多半没有生效：`tauri.conf.json` 没有设 `installMode`，安装器按默认只装给当前用户、不提权，而 `netsh` 添加规则需要管理员（`src-tauri/nsis/firewall-hooks.nsh`；未在 Windows 上核实），未改。

## 附录：界面功能明细

下面按页面列出每个可见功能，迁移某页时逐条核对。

路径相对 `airport-client/src/`（`speed.html`、`src-tauri/` 相对 airport-client 根）；`pages/x` 指其 `index.vue`。「重应用」= 系统代理/TUN 已连接时 `set_connection_mode{config}`，否则 `disconnect→save_profile→connect`。
### 1. 应用外壳（标题栏 / 侧边栏 / 主区）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 登录页/主界面切换（启用登录、无令牌且非本地模式才显示登录页） | App.vue | 无 | 无 |
| 侧边栏 8 项：首页/节点/订阅/连接/日志/网络检测/局域网/设置（帮助页时高亮设置） | layout/sidebar, components/ui/SidebarNav.vue | 无 | 无 |
| 侧栏文字按语言自动缩小字号 | components/ui/SidebarNav.vue | 无 | ResizeObserver、Range 量文字宽、document.fonts |
| 自绘标题栏可拖动、macOS 红绿灯留位 | layout/header, ui/SidebarNav.vue | 窗口拖动 | data-tauri-drag-region |
| 页面标题 + 连接状态胶囊 | layout/header, components/ui/StatusIndicator.vue | connection://state | 无 |
| 账户菜单（仅启用登录）：管理订阅、退出/返回登录；点外部或 Esc 关闭 | layout/header, stores/account.ts | clear_profile | 无 |
| 最小化/最大化/关闭（仅原生且非 mac；关闭实为隐藏到托盘） | layout/header, stores/window.ts | 窗口 minimize/toggleMaximize/close（Rust 拦截 CloseRequested） | 无 |
| Kill Switch 阻断横幅 +「解除」（即断开） | layout/main | disconnect | 无 |
### 2. 登录页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 邮箱/密码登录（忙碌态、错误），成功后拉套餐订阅与节点并导入 | pages/login, stores/account.ts | HTTP /api/v1/app/auth/login、subscriptions、nodes；fetch_subscription、validate_subscription、save_profile | HTTP 走 WebView fetch |
| 记住我 + 启动时静默恢复会话 | stores/account.ts | get/set_client_setting(session)；/auth/refresh | fetch |
| 「不登录直接用订阅」→订阅页 | pages/login | 无 | 无 |
| 登录窗拖动条、最小化/关闭（非 mac） | pages/login | 窗口 API | data-tauri-drag-region |
### 3. 概览页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 连接/断开/连接中取消（另有装饰性大圆按钮，同一开关） | pages/overview, stores/connection.ts | tun_service_status/install_tun_service、save_profile、inspect_proxy_port、connect/disconnect、proxy_diagnostics；connection://progress | 大圆按钮为纯 CSS 造型 |
| 当前节点条（地区/链路摘要/协议·订阅/延迟/已连时长）点击进节点页；「切换节点」链接 | pages/overview, stores/ui.ts | get_auto_selection | 无 |
| 单节点/链式切换（链式取首个链组，无则跳节点页）+ 链组下拉 | pages/overview, stores/chain.ts | select_node、mirror_profile 或重应用 | 无 |
| 接管方式：系统代理/TUN/手动 | stores/connection.ts | set_connection_mode、save_profile、connect/disconnect、tun_service_* | 无 |
| 路由：规则/全局/直连 | stores/connection.ts | 重应用 | 无 |
| 实时上下行、60 秒折线、本次累计流量 | components/TrafficCard.vue | connection_traffic、set_connection_watch | 内联 SVG 折线、visibilitychange |
| 订阅用量卡（剩余/进度条/已用总量/套餐·到期/「管理」） | pages/overview | 无 | 无 |
| 出口 IP 卡（归属/运营商/ASN/时区；悬停看来源与时间） | components/ExitInfo.vue | get_exit_info{viaProxy} | Intl.DisplayNames（国家名） |
| IP 显示开关（默认隐藏）、手动刷新、300s 自动刷新开关 | components/ExitInfo.vue | get_exit_info、set_client_setting(ipVisible/ipAutoRefresh) | 无 |
### 4. 节点页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 搜索名称/地区/协议（含自动卡）；过滤时「测试」只测筛选结果 | pages/nodes | 无 | 无 |
| 排序：原顺序/最低延迟（记忆） | pages/nodes, stores/nodes.ts | 无 | localStorage |
| 全部测速/停止、进度条与汇总 | pages/nodes, stores/probe.ts | begin_probe、probe_delay、end_probe | 无 |
| 双列节点卡单选（地区/协议/使用中），方向键/Home/End | pages/nodes, components/ui/VirtualList.vue, composables/useVirtualWindow.ts | select_node+mirror_profile，失败则重应用 | 自写虚拟列表（ResizeObserver/rAF/scroll） |
| 自动选择卡（提示每 3 分钟检测；连接中显示实际节点名） | pages/nodes, stores/probe.ts | get_auto_selection、select_node | 无 |
| 点延迟标签单点重测；悬停看冷/热延迟与错误 | pages/nodes | begin_probe、probe_delay、end_probe | title 提示 |
| 节点计数；空态：无匹配、无节点（带「管理订阅」按钮） | pages/nodes | 无 | 无 |
| 节点 TLS 设置（指纹/分片/密码套件/ALPN/WS early data，保存或重置；仅外部订阅；不断开现有连接） | components/NodeTlsDialog.vue | validate_subscription、save_subscriptions | `<dialog>` |
| 链式编辑器浮层（Esc/点背景关闭） | pages/nodes | 无 | 自绘浮层 |
| 链组：新建/载入/命名(≤40)/保存/删除/清空 | pages/nodes, stores/chain.ts | 无 | localStorage |
| 添加跳点（下拉带延迟）、移除、入口/中继/出口标记 | pages/nodes, components/ui/SelectMenu.vue | 无 | 无 |
| 拖拽重排跳点 | pages/nodes | 无 | pointer 事件 + getBoundingClientRect |
| 链路端到端测试（延迟/错误） | stores/probe.ts | begin_probe、probe_delay、end_probe | 无 |
| 应用链路/停用链路 | stores/connection.ts | 重应用 | 无 |
### 5. 订阅页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 机场套餐卡（仅登录）：刷新、启用（已连接先确认） | pages/subscriptions, stores/account.ts | /api/v1/app/*；fetch_subscription、validate_subscription、save_profile | HTTP 走 WebView |
| 订阅卡信息：已用/总量、进度(≥100% 告警)、过期高亮、更新时间、「使用中」；空列表提示 | components/SubscriptionCard.vue, pages/subscriptions | 无 | 无 |
| 复制套餐订阅链接（先确认泄露风险） | stores/subscriptions.ts | 无 | navigator.clipboard |
| 二维码分享（套餐与外部订阅），点背景关闭 | pages/subscriptions | 无 | uqr→内联 SVG、`<dialog>` |
| 启用/切换外部订阅（已连接先确认） | stores/subscriptions.ts | disconnect、save_profile、connect | 无 |
| 手动更新订阅（含 provider、格式转换、校验） | stores/subscriptions.ts | fetch_subscription_details、fetch_provider、convert_subscription、validate_subscription、save_subscriptions | 无 |
| 删除订阅（危险确认；在用则断开并清配置） | stores/subscriptions.ts | disconnect、clear_profile、save_subscriptions | 无 |
| 右键菜单：启用/分享/编辑信息/编辑文件/编辑节点/更新/删除；Esc、点遮罩关闭 | pages/subscriptions | 同各项 | contextmenu 坐标定位、window keydown |
| 编辑信息：名称、URL（改则重拉）、自动更新周期 | components/ProfileInfoDialog.vue | fetch_subscription_details、save_subscriptions | `<dialog>` |
| 编辑源文件：剪贴板粘贴、格式化 JSON、放大/收起、保存（在用则重连） | components/ProfileEditor.vue | validate_subscription、save_subscriptions、save_profile、connect | clipboard.readText、`<dialog>` 抽屉 |
| 代码编辑器：语法高亮、行号、Tab 缩进 | components/CodeEditor.vue | 无 | 透明 textarea 叠 v-html 高亮层 + 滚动同步 |
| 编辑节点：粘贴 URI/Base64 添加、筛选、删除、「高级」转原文 | components/ProfileNodesDialog.vue | convert_subscription、validate_subscription、save_subscriptions | `<dialog>` |
| 局域网配置同步：扫描设备、拉对方配置合并并按对方选择激活/重连 | components/LanSyncDialog.vue, stores/subscriptions.ts | lan_start、lan_refresh_devices、lan_scan_subnet、lan://devices、lan_sync_pull | `<dialog>` |
### 6. 连接页（应用 / 连接视图）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 应用/连接/规则三段切换 + 顶部计数 | pages/connections, ui/SegmentedControl.vue | 无 | 无 |
| 搜索主机/进程/链路：区分大小写/全词/正则（无效正则提示） | ui/SearchField.vue, lib/connection-search.ts | 无 | 无 |
| 应用表：连接数、上下行速率、当前策略 | pages/connections, ui/DataTable.vue | list_connections、set_connection_watch | 虚拟化 HTML 表格、visibilitychange |
| 应用图标 | components/AppIcon.vue, lib/app-icon-cache.ts | application_icon | Blob + object URL |
| 策略筛选：全部/已配置/代理/直连/屏蔽 | pages/connections | 无 | 无 |
| 点应用行→只看该应用连接；点标签清除范围 | pages/connections | 无 | 无 |
| 连接表（主机/总量/速率/链路）+ 活动/已关闭切换（带计数） | pages/connections | list_connections | 虚拟表格 |
| 关闭全部（气泡确认；仅未限定应用时） | pages/connections | close_connections{id:null} | popover="auto" |
| 连接详情气泡：通用/路由字段、原始 JSON 折叠、文字可选；Esc 关闭 | components/ConnectionDetails.vue | 无 | Popover API、getBoundingClientRect、ResizeObserver、`<details>` |
| 关闭单条连接 | pages/connections | close_connections{id} | 无 |
| 应用网络策略气泡：跟随/代理/直连/屏蔽（带说明）→保存；未知应用只提示 | pages/connections, stores/settings.ts | set_application_policy | popover="auto"、定位计算 |
| 错误条与空态（未连接/无活动/无已关闭/无匹配） | pages/connections | 无 | 无 |
### 7. 规则视图（连接页第三段）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 分页规则表（100 条/页，首/上/下/末页） | pages/rules, lib/rule-viewer.ts | 无（解析当前配置） | 无 |
| 搜索（120ms 防抖，带匹配选项）+ 来源筛选（全部/用户/应用/内置/订阅/兜底） | pages/rules | 无 | 无 |
| 中国 geosite 直连、广告拦截开关（仅内置分流且规则模式） | pages/rules, stores/connection.ts | 重应用 | 无 |
| 编辑订阅规则：增改删、内容校验、策略、筛选、保留复杂规则 | components/ProfileRulesDialog.vue | validate_subscription、save_subscriptions（在用则重连） | `<dialog>` |
| 自定义规则集列表：启停、刷新远程、删除（确认）、重置替换模式、失效目标提示 | components/CustomRuleSets.vue, stores/custom-rules.ts | validate_subscription、set_client_setting(customRuleSets)、重应用 | `<dialog>` |
| 规则集增改：名称、URL 或本地文件、合并/替换、目标、间隔 0–720h、经代理 | 同上 | import_custom_rules{url,viaProxy}（url 空时原生选文件） | `<dialog>` |
| 空状态「去订阅页」、错误提示 | pages/rules | 无 | 无 |
### 8. 日志页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 虚拟化日志列表、跟随最新开关、到底部、底栏状态（实时/暂停/失败）与条数 | pages/logs, stores/logs.ts | read_logs（仅本页，每 1s） | 虚拟滚动、ResizeObserver、CSS 变量估行宽 |
| 搜索（大小写/全词/正则）+清除；无效正则给「关闭正则」按钮 | pages/logs | 无 | 无 |
| 级别筛选、来源筛选（客户端/内核/TUN） | pages/logs, lib/log-viewer.ts | 无 | 无 |
| 暂停/继续（冻结快照） | pages/logs | 无 | 无 |
| 手动刷新、读取失败重试、空态重置筛选 | pages/logs | read_logs | 无 |
| 复制当前过滤结果 | pages/logs | 无 | navigator.clipboard |
| 导出 .log 文件 | pages/logs | 无 | Blob + object URL + `<a download>` |
| 点行看详情气泡、复制单行 | pages/logs | 无 | popover="auto" |
### 9. 网络检测页（质量 / 安全两段）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 两段切换（互切保留状态） | pages/network-check | 无 | 无 |
| 当前节点完整检测/取消（进度，可勾选含测速） | components/NetworkQuality.vue, composables/useNetworkQuality.ts | begin_probe、probe_delay、probe_speed、probe_speed_up、probe_unlock、end_probe | 无 |
| 评分、延迟/抖动/失败率/上下行、方法折叠、每节点最近 10 次历史（仅内存）、隐私摘要跳安全段 | components/NetworkQuality.vue | 无 | `<details>` |
| IP 面板：显示/隐藏、刷新、归属/ASN/位置（类型、黑名单标「未评估」） | components/NetworkQuality.vue | get_exit_info | 无 |
| 导出报告 PNG | lib/quality-report.ts | save_quality_report{png} | canvas、document.fonts、读 CSS 变量；浏览器退化为下载 |
| 解锁检测：分类筛选、开始/重测/单项重试/取消、地区与状态 | components/UnlockCheck.vue, lib/quality-services.ts | probe_unlock；卸载时 unlock_cancel | 打包 PNG 图标（缺图用首字母） |
| 接管方式切换（确认） | pages/network-check | set_connection_mode 等 | 无 |
| TUN 下 IPv6 / Kill Switch 开关（确认）、守护状态、DNS 摘要跳设置 | pages/network-check | save_network_settings | 无 |
| 网络修复弹窗：连接/系统代理/DNS 逐项修、一键修复、重查（确认） | pages/network-check, composables/useNetworkRepair.ts, lib/network-repair.ts | network_check、flush_dns_cache、disconnect、set_connection_mode、save_profile、connect | `<dialog>` |
| 健康检查（本地/代理/DNS/出口 IP）与检查时间 | pages/network-check | network_check | 见下行 WebRTC |
| 隐私项 DNS/IPv6/WebRTC 泄露（带说明）；非 TUN 时「保护隐私」一键切 TUN | pages/network-check, lib/privacy-check.ts, lib/webrtc-check.ts | set_connection_mode 等 | RTCPeerConnection+STUN（浏览器独有） |
| 网速测试弹窗：流量消耗提示、开始/重测、仪表盘、延迟/下载/上传，关闭即取消 | components/SpeedTestDialog.vue, SpeedGauge.vue, stores/probe.ts | begin_probe、probe_delay、probe_speed(_up)、end_probe；probe://speed(-up) | `<dialog>`、SVG 弧+指针 CSS 过渡 |
| 手动浏览器检测链接（DNS/WebRTC/IP） | pages/network-check | open_external | 无 |
### 10. 局域网传输页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 本机名与「可发现」指示点 | pages/lan | lan_start、lan_get_local_device、lan_get_settings | 无 |
| 刷新设备（组播刷新+子网扫描） | pages/lan | lan_refresh_devices、lan_scan_subnet；lan://devices | 无 |
| 「+」抽屉：搜索附近/我的二维码/手动连接/管理配对（点外部关闭） | pages/lan | 无 | CSS 过渡、window click/blur/resize |
| 已配对分组（可折叠、计数、类型图标、在线状态、地址、空提示） | pages/lan | lan_list_trusted | 无 |
| 附近设备分组（可折叠）、「配对」按钮、搜索中/无设备空态 | pages/lan | lan_pair | 无 |
| 选中设备开会话（头部状态/地址；未选时占位页） | pages/lan | lan_get_conversation | 无 |
| 时间线：隔≥5 分钟插时间（今天/昨天/周几/月日）、自动滚底、空会话提示；别的会话来文本弹 toast | pages/lan | lan://text、lan://transfer | Intl.DateTimeFormat、scrollTop |
| 发送文件（原生选择框，多选） | pages/lan | lan_pick_files、lan_send_files | 无 |
| 发文本：Enter 发送、Shift+Enter 换行、输入法组词不发、64KB 上限 | pages/lan | lan_send_text | TextEncoder、isComposing |
| 输入框内粘贴文件即发送剪贴板文件 | pages/lan | lan_clipboard_files、lan_send_files | paste 事件 clipboardData.files |
| 文本气泡（可选中）；文件气泡（类型图标/大小/状态，点击打开） | pages/lan, components/FileTypeIcon.vue | lan_open_path | Iconify 彩色 SVG 图标 |
| 传输进度条/字节/百分比 | pages/lan | lan_list_transfers；lan://transfer、lan://progress | CSS transform 进度条 |
| 暂停/继续/取消传输 | pages/lan | lan_pause_transfer、lan_resume_transfer、lan_cancel_transfer | 无 |
| 发送失败/取消的消息「重发」（先删旧记录） | pages/lan | lan_delete_file(path=null)、lan_send_text/lan_send_files | 无 |
| 右键菜单（文本）：复制/粘贴文件/删除；支持菜单键、Shift+F10、方向键、Esc | pages/lan | lan_clipboard_files、lan_delete_file | Teleport 菜单、坐标钳位、clipboard.writeText |
| 右键菜单（文件）：复制文件到剪贴板/删除/打开/打开所在文件夹 | pages/lan | lan_copy_file_to_clipboard、lan_delete_file、lan_open_path、lan_reveal_path | 同上 |
| **删除记录会连原文件永久删除**（确认框「删除这条记录和原文件？」；发出的记录 savePath 是源文件，同样会删） | pages/lan, src-tauri/src/lan_transfer.rs | lan_delete_file(savePath) | 无 |
| 解除配对（会话头部或管理弹窗，需确认） | pages/lan, components/lan/PairedManageDialog.vue | lan_unpair、lan_list_trusted | `<dialog>` |
| 按地址手动添加设备 | components/lan/AddDeviceDialog.vue | lan_add_manual_device | `<dialog>` |
| 我的二维码（clashnova://lan?…；显示 IP:端口；无 IP 提示） | components/lan/MyQrDialog.vue | lan_get_local_device | uqr SVG + v-html |
| 设置：设备名≤64、可发现、接受传入、自动接收已配对 | components/lan/SettingsDialog.vue | lan_update_settings | `<dialog>` |
| 配对请求（接受/拒绝，Esc=拒绝，30s 自动拒绝，排队去重） | components/lan/PairRequestDialog.vue | lan://pair、lan_respond_pair | `<dialog>` |
| 接收请求（文件清单或正文预览，接受/拒绝，Esc=拒绝，排队） | components/lan/IncomingRequestDialog.vue | lan://incoming、lan_respond_incoming(dir=null) | `<dialog>` |
### 11. 设置页
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 分页：通用/网络/快捷键/更新/关于（页内切换保留草稿） | pages/settings | 无 | 无 |
| 语言 7 种（en/zh-CN/ja/ko/de/fr/ru） | pages/settings, stores/i18n.ts | 无（托盘文案随 sync_tray 更新） | localStorage |
| 主题：跟随系统/浅色/深色 | pages/settings, stores/ui.ts | 无 | matchMedia、CSS 变量 |
| 显示实时网速（托盘；Windows 为悬浮窗） | pages/settings, stores/settings.ts | sync_tray{showTraySpeed} | 无 |
| 开机自启（确认、错误提示） | stores/settings.ts | autostart 插件 enable/disable/isEnabled | 无 |
| 局域网接收目录：显示/选择 | components/settings/LanStorageSettings.vue | lan_get_settings、lan_pick_save_directory | 无 |
| 日志目录显示与打开 | pages/settings, lib/log-dir.ts | log_directory、open_log_directory | 无 |
| 接管方式（确认） | pages/settings | set_connection_mode 等 | 无 |
| TUN 服务：检查/授权安装/修复/卸载（确认）+状态 | components/settings/TunServiceSettings.vue, lib/tun-service.ts | tun_service_status、install_tun_service、uninstall_tun_service | 无 |
| 路由模式（确认） | pages/settings | 重应用 | 无 |
| 系统代理诊断「重新检查」、本地代理地址、并发测速数(1–64) | pages/settings, stores/probe.ts | proxy_diagnostics | 无 |
| 允许局域网访问、代理端口 | pages/settings | load/save_network_settings | 无 |
| 本机局域网代理地址：复制、刷新（窗口聚焦/联网时自动） | components/settings/LanProxyAddresses.vue | get_lan_addresses | clipboard、window focus/online |
| TUN 选项：栈(sing-tun/mixed/system/gvisor)、MTU、严格路由、Kill Switch、IPv6、自动重定向(仅 Linux)、排除网段 | pages/settings | 同保存 | 无 |
| DNS：模式(fakeip/远程)、国内(本地/AliDNS/DNSPod)、远程(Cloudflare/Google/Quad9) | pages/settings | 同保存 | 无 |
| 保存网络设置（带风险确认；已连接时禁用） | pages/settings | save_network_settings | 无 |
| 全局快捷键启用开关 | components/settings/ShortcutSettings.vue | save_shortcuts | 无 |
| 录制显示窗口/连接/路由三项（须含 Ctrl/Alt/Meta；A–Z、0–9、F1–F12；Esc 取消、退格清除）、保存、生效状态 | ShortcutSettings.vue, lib/shortcut-keys.ts | load_shortcuts、save_shortcuts、set_shortcut_recording | KeyboardEvent.code 映射 |
| 检查更新与状态 | components/settings/AppUpdateSettings.vue, stores/update.ts | check_app_update | 无 |
| 自动检查开关、间隔 1–168h、经代理 | 同上 | set_client_setting(appUpdateSettings) | checkValidity |
| 版本说明、下载进度、安装并重启（确认，先断开） | 同上 | updater 插件、process relaunch、disconnect | `<progress>` |
| 版本号、GitHub/X/Telegram、查看帮助 | pages/settings | getVersion、open_external | 无 |
### 12. 帮助页（从设置→关于进入）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 返回设置 | pages/help | 无 | 无 |
| 搜索 + 分类筛选 + 结果计数/空态 | pages/help | 无 | 无 |
| 文章折叠展开（正文只有中/英两套，非 en 语言显示中文） | pages/help, pages/help/help-content.ts | 无 | `<details>` |
### 13. 全局弹窗与提示
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 添加订阅：名称≤80、URL（也认 clash: 链接）或本地文件、自动更新周期、错误、忙碌时不可关 | components/AppDialogs.vue, stores/subscriptions.ts | fetch_subscription_details、fetch_provider、convert_subscription、validate_subscription、save_subscriptions | `<input type=file>` 读文件、`<dialog>` |
| 深链接导入确认（显示名称与主机） | components/AppDialogs.vue | deep-link 插件 | `<dialog>` |
| 通用确认框（单实例；Esc/点背景=取消；危险样式；详情列表） | components/ui/ConfirmationHost.vue, lib/confirmation.ts | 无 | `<dialog role=alertdialog>` 焦点圈定 |
| 端口占用确认（列进程 PID，同意后结束） | stores/connection.ts, lib/port-conflict.ts | inspect_proxy_port、release_proxy_port | 无 |
| 应用内 toast（右下、可关、5s/错误 8s、3s 去重） | components/NotificationHost.vue, lib/notification-center.ts | 无 | CSS 过渡 |
| 系统通知（连接状态变化、TUN 服务结果） | lib/notifications.ts | send_desktop_notification、notification 插件权限 | 无 |
| 局域网配置同步请求（任意页面弹确认，30s 超时） | composables/useLanSyncResponder.ts | lan://sync、lan_respond_sync | 无 |
| 连接时 TUN 服务缺失即拉起安装授权；版本旧只提示一次 | lib/tun-service.ts | tun_service_status、install_tun_service | 无 |
### 14. 托盘与全局快捷键
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 托盘图标随连接状态变化、悬浮提示；左键单击唤起主窗 | src-tauri/src/tray.rs, stores/connection.ts | sync_tray | 无 |
| 菜单：打开、系统代理/TUN、规则/全局/直连、配置名、节点子菜单、状态、连接/断开、更多(订阅/设置/帮助)、退出 | 同上 | sync_tray（文案与节点由前端下发）；tray://action | 无 |
| 实时网速：macOS/Linux 托盘标题、菜单速度行、macOS/Windows 悬浮提示 | src-tauri/src/tray.rs, tray_speed.rs | sync_tray{showTraySpeed} | 无 |
| 全局快捷键：显示/隐藏主窗、连接开关、路由切换 | src-tauri/src/shortcuts.rs, stores/connection.ts | tray://action(toggle-connection/toggle-route) | 无 |
### 15. 悬浮网速窗（仅 Windows）
| 功能 | 前端文件 | 用到的原生命令/事件 | 依赖浏览器/DOM 的地方 |
|---|---|---|---|
| 136×40 无边框透明置顶小窗，随开关显隐，每 5s 重新置顶 | speed.html, speed/main.ts, src-tauri/src/speed_window.rs | sync_tray{showTraySpeed}、setAlwaysOnTop | 透明网页+CSS |
| 上下行速率（1s 轮询；未连接置灰归零，出错显示 —） | speed/main.ts | connection_traffic | 无 |
| 拖动并记住位置 | speed.html, speed_window.rs | 无（Rust 写 speed-window.json） | data-tauri-drag-region |
### 容易漏掉的行为
- **启动**：主窗先隐藏→迁移偏好、载入设置/订阅/状态→恢复订阅、接管方式与会话→定尺寸后显示→崩溃恢复与托盘/深链接监听并行；无历史偏好时自动启用首个订阅（stores/connection.ts、stores/window.ts、src-tauri/src/lib.rs）。
- **持久化（迁移重点）①** WebView localStorage：主题、语言、路由模式、geosite/去广告、各配置的选中节点/链路/链组、接管方式、节点排序、测速并发、网速开关、baseUrl/email、当前订阅 id（stores/*.ts 的 persist）。
- **持久化②③** client_setting：networkSettings、networkSecurity、appPolicies、customRuleSets、session、mainWindow、ipVisible、ipAutoRefresh、notifications、appUpdateSettings、appUpdateResume；订阅、网络设置、快捷键、悬浮窗位置另有原生存储（lib/settings-store.ts）。
- **窗口**：登录窗 360×500 不可缩放；主窗记忆尺寸（400ms 防抖，最大化/全屏不记），位置由 window-state 插件记（stores/window.ts、lib.rs）。
- **关闭≠退出**：关闭即隐藏；二次启动唤起已有实例；托盘「退出」或系统退出时停测速与内核（lib.rs、tray.rs）。
- **连接前置**：通知权限→TUN 模式自动装服务（管理员授权）→save_profile→端口占用检查→connect→代理诊断；切模式/路由/节点/链路失败回滚，系统代理↔TUN 热切换由后端事务完成（stores/connection.ts）。
- **恢复**：take_crash_recovery 为真时静默重连（无配置或 TUN 未就绪仅提示）；更新安装前记 appUpdateResume，24h 内启动自动重连（lib/crash-recovery.ts、stores/update.ts）。
- **深链接**：clashnova://open|nodes|settings|connect(→连接页)|subscription/import?code=（走 redeem 接口）；clash/clashmeta://install-config（仅 https 或本机 http）；导入须确认；Win/Linux 运行时注册（lib/deep-link.ts、stores/subscriptions.ts）。
- **定时刷新**：流量 1s、连接页 1.5s（窗口隐藏即停，并经 set_connection_watch 通知原生）；日志 1s；自动选择 5s；出口 IP 300s；订阅按各自周期自动更新（手改节点/规则后停更）；规则集每 5 分钟查到期；更新检查启动 15s 后、之后每 N 小时（默认 6；设经代理且未连接时跳过）。
- **托盘同步**：状态/语言/节点变化即 sync_tray，返回 false 时 200ms 重试；托盘与快捷键动作由前端执行（stores/connection.ts）。
- **页面切换即卸载**（layout/main 用 v-if）：搜索、筛选、草稿、检测历史丢失；切页会取消未决确认框并滚回顶部（stores/ui.ts）。
- **局域网常驻**：服务随应用启动；配对/接收/新文本提示只在局域网页打开时监听，只有配置同步请求是全局监听。
- **全局交互**：默认禁右键菜单、文字不可选（输入框及日志、连接详情、聊天气泡、地址/路径等例外）；下拉、分段控件、节点网格有键盘导航，HelpTip 聚焦显示、Esc 关闭（stores/window.ts、styles/app.scss、components/ui/*）。
- **i18n**：原生错误与日志行以 key 传递，前端翻译显示，原生版需带上全部词条（stores/logs.ts、i18n/*）。
- **非界面逻辑也在前端，换 UI 须一并迁**：sing-box 配置生成（stores/connection.ts buildProfileConfig）、订阅解析与规则（lib/subscription-*、route-rules 等）、账户 HTTP 接口（stores/account.ts）、日志脱敏与 5000 行窗口（lib/log-viewer.ts）。
### 代码里有、界面没接
- components/settings/NotificationSettings.vue（系统通知开关+测试按钮）无任何引用：当前界面没有通知开关，偏好默认开。
- lib/network-security.ts（保护模式/DNS 防泄漏/IPv6 策略/恶意域名）只持久化，没有页面使用；src/directive/* 指令未注册。
- probe_node、lan_get_history、lan_clear_history、lan_stop 有封装但界面不调用；UnlockCheck 的独立模式（unlock_check）走不到（唯一挂载处用 probe_unlock）。
### 说明与未核实
- 仅静态阅读，未运行应用；Rust 只抽查了托盘、关闭、快捷键、悬浮窗、局域网删除相关代码；help-content.ts、样式和小型基础组件为略读。
- 局域网页未打开时到达的配对/接收请求，原生端如何处理（超时或丢弃）未核实。
