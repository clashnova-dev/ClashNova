# 组件规范

| 组件 | 规范 |
|---|---|
| Button | 主操作钴蓝填充，次操作中性底色或文字；高度 36–40px，支持 loading、disabled、focus-visible |
| IconButton | 统一线性图标 18–20px，提供可访问名称和 Tooltip |
| NavigationRail | 图标+标签，浅蓝选中背景，支持键盘和窄窗口 |
| Select / SegmentedControl | 高度 34–36px，小圆角，明确选中状态，不依靠颜色单独传达 |
| Metric | 等宽数字，单位字号较小，固定数字区域防止跳动 |
| NodeRow | 48–56px 行高，名称优先，协议次级，延迟右对齐，明确选中及检测状态 |
| Progress | 6–8px 高，明确已用/剩余语义，未知额度不显示伪百分比 |
| Chart | 细线、弱网格、真实时间序列，上传下载同时有文字或图例区分 |
| Dialog | 适度圆角、清晰标题、主次操作；焦点约束、Esc、关闭后焦点恢复 |
| Feedback | loading、empty、error、offline、permission denied 等独立状态 |

## 排版
正文 13–14px，辅助文字 12px，区块标题 16–18px，页面标题 24–28px，连接主标题 32–36px。字体优先使用系统原生字体。数字使用 font-variant-numeric: tabular-nums。不要全局强制英文大写或增加中文字符间距。

## 状态
连接：未连接、连接中、已连接、断开中、失败；不能把未知状态显示为成功。
测速：未检测、检测中、成功、超时、配置错误；保留真实错误信息。
主题：浅色、深色、跟随系统；遵循 prefers-reduced-motion。正常正文对比度目标 4.5:1，交互边界和焦点按 WCAG 适用要求检查。
