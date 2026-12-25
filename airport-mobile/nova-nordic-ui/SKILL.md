---
name: nova-nordic-ui
description: Design, implement, refactor and review ClashNova interfaces using Nordic functionalism, restrained blue-white colors, open layouts and native desktop interaction. Use for Vue/Tauri UI, themes, components, responsive layouts and Flutter design-token alignment.
---

# Nova Nordic UI

## 目标
以北欧功能主义为核心：功能决定形式，清晰、安静、自然、克制。打造原生桌面网络工具，而非网页后台。默认使用蓝白主题，保留 ClashNova 原有品牌资产。

## 工作流程
1. 检查现有主题、组件、路由、状态管理、窗口尺寸及业务接口。
2. 阅读 references/design-tokens.css、layout.md、components.md 和 review-checklist.md；跨端同步时读取 design-tokens.json。
3. 优先复用现有组件和业务逻辑，将设计变量映射到现有主题系统，不建立重复主题层。
4. 先实现公共布局与基础控件，再修改目标页面。未要求的页面不要擅自重写。
5. 验证浅色、深色、最小窗口、长文本、键盘操作和全部业务状态。
6. 执行项目已有类型检查、测试和构建命令；报告实际结果及未验证事项。

## 强制设计原则
- 白色为主背景，雾灰为辅助表面，钴蓝仅用于主要操作、选中状态及数据强调。
- 通过排版、对齐、留白、细分割线组织内容；禁止每个模块都套独立卡片。
- 核心数据突出，辅助信息弱化，但保持足够对比度。
- 默认无阴影、无渐变、无玻璃拟态、无装饰性地图、无无意义动画。
- 保留品牌 Logo；统一线性图标，不使用 Emoji 替代业务图标。
- 主按钮可用胶囊形；普通输入框和控件使用克制的小圆角。
- 禁止硬编码主题颜色、重复 CSS、无意义嵌套、额外 UI 框架和临时样式补丁。

## 首页结构
极窄导航栏 + 开放式主内容。顶部为品牌和运行状态；首屏突出连接状态、主连接操作；右侧为连接控制图形。其下为当前节点、延迟、连接时长信息条，再下为连接方式、系统接管和路由模式。底部以细线划分实时流量和订阅用量。出口信息、常用节点可在紧凑扩展区呈现，不得删除已有功能。

## 工程约束
保留 Tauri 2、Vue 3、TypeScript、Rust、sing-box 架构及 IPC 契约。使用 Composition API 和严格类型。主题、导航、UI 重构不得触发无关的内核重启或断开连接。实时数据局部更新，列表按需虚拟化，事件订阅正确释放。所有数据来自真实接口；缺失时明确展示不可用状态，不伪造数据。保留国际化和平台差异。敏感 IP、订阅链接按现有隐私规则展示。

## 交付
输出修改文件、设计决策、功能保留情况、测试结果及剩余风险。未运行测试不得声称通过。
