# 订阅格式兼容范围

导入入口共用同一条解析链：远程订阅、本地文件、编辑源文件和刷新订阅。
原始内容保存在 `sourceRaw`；转换后的运行配置单独保存。解析失败不替换已有订阅。

| 来源格式 | 已接入的内容 |
| --- | --- |
| Shadowrocket | 分享 URI 列表、Base64 包装的 URI 列表 |
| Clash / Stash | YAML/JSON 节点、select/url-test/fallback/load-balance 策略、路由规则 |
| sing-box | JSON/YAML 配置，沿用版本迁移与校验逻辑 |
| v2ray / 通用 Base64 | 分享 URI 与 Base64 集合 |
| Surge / Loon | `[Proxy]` 节点、`[Proxy Group]` 策略、`[Rule]` 规则及纯节点列表 |
| Quantumult X | 本地/远程节点、本地/远程规则、`[policy]`、资源/节点名称筛选、纯节点列表 |

INI 节点支持 SS、VMess、VLESS、Trojan、HTTP(S)、SOCKS5、Hysteria2、TUIC v5、AnyTLS 的已实现参数；包括常见 TLS/SNI、证书验证、公钥 pin、Reality、ALPN、WebSocket/HTTP 传输、Hysteria2 Salamander、简单混淆、认证和 IPv6 地址。SOCKS over TLS 使用本项目内核的 `socks-tls` 出站，认证和 SOCKS 请求都在 TLS 内传输；UDP 仅允许加密通道中的 UoT，不回退到明文 SOCKS UDP。含引号的密码不会被逗号或等号截断。

Clash provider 支持 HTTP/HTTPS YAML 节点、URI/Base64 节点、inline 集合；规则集合支持 YAML/text，以及 domain/ipcidr MRS。MRS 缓存保存二进制原文，在有超时和内存上限的独立内核进程解码。支持名称前后缀、筛选、缓存和刷新。AND/OR/NOT 规则保留嵌套结构；SUB-RULE 支持嵌套和远程规则集，未命中继续匹配主规则，检测循环引用；IN-USER、IN-NAME、SRC-IP-CIDR6 映射为对应条件。url-test 支持零容差。

Surge `policy-path`、`policy-regex-filter`、远程 `RULE-SET`/`DOMAIN-SET` 和 QX `server_remote`/`filter_remote` 共用 provider 下载、缓存与刷新。QX 支持 `enabled`、`update-interval`、`force-policy`，禁用资源不下载。远程节点片段只允许节点，避免递归下载和悄悄丢失片段内的路由。URI provider 支持名称前后缀、TFO、UDP、SNI、证书验证和 dialer-proxy 的字段覆盖。

文件选择器接受 `.json`、`.yaml`、`.yml`、`.txt`、`.conf`、`.ini`、`.list`。
输入框接受 `clash://install-config` / `clashmeta://install-config`，沿用系统唤起入口的地址校验，只持久化解出的订阅 URL。下载默认使用 `clash.meta` UA，保留 URL 的显式格式参数。

## 不等于完整模拟其他客户端

订阅格式和底层协议是两回事。sing-box 无法执行其他客户端的全部功能，因此不能保证任意配置“100% 无损兼容”。

- 不实现 Surge/Loon/QX 的脚本、MITM、Rewrite、模块及客户端专属设置；含未实现的非空区段或节点参数时明确报错，不静默删除。
- Snell 等未实现协议不伪装成普通代理。Clash 混合订阅中的 SSR 候选继续按已有机制排除并提示；规则直接依赖 SSR 或导致空组时拒绝转换。
- 组合规则中的目标 IP/GEOIP 条件需显式 `no-resolve`；需要按短路顺序触发 DNS 的组合规则暂不转换，避免提前解析改变分流结果。
- 文件型 provider、加密 provider、代理下载 provider 和 MRS classical 未实现。QX 的脚本资源解析器、设备条件、内置 FILTER_REGION/FILTER_LAN 等客户端资源未模拟；URI provider 未实现的 override 明确报错。
- QX UoT 支持 `sp.v1`/`sp.v2`；旧 SSR-python 的 `udp-over-tcp=true` 无法等价映射，明确报错。证书公钥 pin 与整个证书指纹不同，后者尚未实现；SS 插件无法传递的 TLS 覆盖参数也明确报错。
- 原文/单个下载有 2 MiB 上限，MRS 解压有 16 MiB 上限；现有运行配置也有 2 MiB 上限。超限会报错，不能宣称大型规则库无限制兼容。
- 测试验证解析、参数、规则、配置检查与组选择逻辑；不代表测试了每一家机场服务器的连通性或每个商业客户端的全部扩展。

## 路由行为与回归

- 路由按顺序匹配，新增编辑规则插入首个无条件终止动作之前，保留既有复杂规则的顺序。
- 外部订阅自带路由规则或默认出口时，不插入客户端内置国内直连/广告规则；应用级策略仍优先。只有无自带路由的配置使用内置分流，对应开关也仅在此时显示。
- Clash 域名、域名后缀和关键词统一小写；正则与进程名保持原有大小写语义。
- classical provider 条目的 `src`/`no-resolve` 放在策略之后；RULE-SET 参数与条目参数合并，不丢失源地址匹配。
- Clash 转换器通过保留入站标记 `clashnova-clash-resolve` 标识兼容解析步骤，配套内核在解析失败时继续后续规则，成功时保留地址用于 IP 匹配。原生 sing-box 的 resolve 行为不变；`no-resolve` 不主动查询 DNS。标记不得附带其他匹配条件或解析选项，内核会拒绝无效标记。
- 已有转换后的订阅需刷新或重新导入，才能重新生成域名归一化和兼容解析步骤。保存的原始订阅不改写。

`tests/rule-regressions.test.ts` 使用实际内核及本地 DNS fixture 验证 NXDOMAIN、成功 IP 分流、no-resolve、新增规则和订阅优先级，不连接用户订阅服务器。

## 策略模式结构

与 Java Strategy 一样，`SubscriptionFormatStrategy` 定义 `matches` / `convert`，具体类实现格式识别和转换，注册表负责选择：

- `SingBoxSubscriptionStrategy`：原生 JSON/YAML。
- `ClashSubscriptionStrategy`：Clash/Stash 配置。
- `IniSubscriptionStrategy`：Surge/Loon/Quantumult X 的节点、策略和规则。
- `ShareLinkSubscriptionStrategy`：Shadowrocket/v2ray 分享链接及 Base64。

`normalizeSubscription` 只编排策略选择、统一校验和提示；下载/转换器通过上下文注入，持久化仍由原来的订阅 store 负责。新格式通过实现接口并注册接入。已识别格式转换失败不会回退到其他解析器，避免把错误配置误当成纯节点导入。相同语法复用策略，不按应用名称复制解析器。

## 订阅选择与保存校验

原生 sing-box 的 `select` 组保留成员和默认项；客户端仅在缺少该组时补建。规则模式的手动切换沿主出口选择器及其嵌套手动组执行，独立按域名分流组不改写。冷启动配置和 Clash API 热切换使用同一选择路径；自动策略组不改成手动组。

旧版 `rcode://` DNS 服务器迁移为 `predefined` 本地响应动作，保留匹配条件及默认响应，不再删除后回落到普通 DNS。未知旧地址明确拒绝。

导入、刷新、provider 更新及源文件编辑在写入副本之前调用打包内核 `check`；检查进程不启动代理监听，有 15 秒超时和输出限制。检查失败不会覆盖源文件、运行配置或中断原连接。该检查验证配置可被内核构造，不保证远端节点、DNS 和远程规则下载一定可达。

## 回归入口

- `node --experimental-strip-types --test tests/*.test.ts`：八类格式样例、真实打包转换器与内核 `check`、密码/IPv6/TLS/WS、规则和 provider。实际二进制不存在时对应集成测试显式跳过，需先运行 `pnpm prepare:sidecars`。
- `pnpm exec vitest run src`：统一导入入口、真实 URL 和原文持久化、失败不覆盖。
- `python3 scripts/prepare-sidecars.py --test`：MRS 边界与损坏输入、策略组行为、SOCKS TLS 认证/加密传输/证书拒绝、Go vet。
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`：二进制缓存、下载和 IPC 相关回归。

格式依据：[Mihomo proxy provider](https://wiki.metacubex.one/config/proxy-providers/content/)、[规则集合](https://wiki.metacubex.one/config/rule-providers/)、[逻辑规则](https://wiki.metacubex.one/config/rules/)、[Surge](https://manual.nssurge.com/policies/overview.html)、[Quantumult X 官方样例](https://github.com/crossutility/Quantumult-X/blob/master/server-complete.snippet)、[Loon](https://nsloon.com.cn/node)。

## 桌面端独立用户规则集

入口：连接 → 规则 → 用户规则集。支持本地文件及 HTTP(S) URL，按文件内容识别格式：

| 格式 | 支持范围 |
| --- | --- |
| sing-box SRS、JSON/JSONC | 由打包内核解码及校验；支持 UTF-8 BOM |
| Clash/Mihomo YAML、JSON payload | domain、ipcidr、可无损转换为 headless 的 classical 条目 |
| 文本、list | 域名、通配符、IPv4/IPv6 CIDR、classical；忽略独立的 `#`、`;`、`//` 注释行 |
| Mihomo MRS | domain、ipcidr；复用现有受限二进制解码器 |

域名/IP/classical 的纯文本列表应使用同一种行为，避免隐式猜测混合内容。classical 中主动 DNS 解析动作、Geo 数据库引用、入站条件、嵌套 RULE-SET 和最终动作不能无损嵌入独立 headless 集合，会整份拒绝；目的 IP 条件需显式 `no-resolve`。这不影响完整订阅转换器原有的 DNS/Geo 转换能力。旧 `.dat`/`.mmdb` 及无法无损反编译的 SRS 条目仍未支持。

规则集不改写订阅原文件；原始导入字节存于私有缓存，转换结果须通过实际内核 `check` 才能保存、应用。格式错误、无效正则、未知条件不会静默丢弃。上限为 32 项、原文件 8 MiB（MRS 2 MiB）、转换后存储合计 1.5 MiB，以 UTF-8 字节计数。

自动刷新内容未变时只更新检查时间，避免重复重载内核；退出后返回的请求不会再写入设置。规则集更新、替换和删除失败时尝试恢复原设置及运行配置，磁盘恢复失败不阻止运行配置恢复。

## 桌面端应用更新兼容性

更新清单及安装包镜像使用 HTTPS，镜像保留原文件名及 URL 编码，仍由 Tauri 内置官方公钥校验签名。代理检查/下载不会在断连时静默改为直连。下载完成并通过校验后才暂停连接、安装；失败尝试恢复原连接。Windows 安装器直接退出前设置正常退出标记，避免看门狗误重启。应用停止后晚到的更新句柄会释放，正在刷新更新信息时不能同时安装旧句柄。

`tests/custom-rule-source.test.ts` 覆盖格式边界及真实内核检查；`src/stores/custom-rules.spec.ts` 与 `src/stores/update.spec.ts` 覆盖刷新、回滚和请求收尾。更新安装失败/恢复使用模拟安装器测试，不等同于 Windows/Linux/macOS 实机完整升级验证。
