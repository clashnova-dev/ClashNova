// IPC 数据契约（DTO）的唯一聚合入口。
//
// 说明：本项目当前未采用 tauri-specta 自动生成绑定（见团队决定），因此这里改为「手动维护、
// 与 Rust 侧 serde DTO 一一对应」的集中声明。所有前端引用的 IPC 数据结构都必须经由本文件，
// 禁止在业务代码里再重复手写等价的 IPC 类型。若未来接入 tauri-specta，本文件将由其生成取代。
//
// 维护约定：新增/修改一个 Tauri command 的入参或返回结构时，先在此登记对应 TS 类型，
// 再到 contracts/commands.ts 建立 命令→(参数,返回) 映射，保证前后端契约始终一致。

import type { Phase } from "../../lib/connection";
import type { NetworkSettings, TunSettings } from "../../lib/network-settings";
import type { AppPolicy } from "../../lib/app-policies";
import type { PortConflict } from "../../lib/port-conflict";
import type { SubscriptionDownload } from "../../lib/subscription-info";
import type { SpeedSample, ProbeDelay } from "../../types/probe";
import type {
  LanLocalDevice,
  LanDiscoveredDevice,
  LanTransferTask,
  LanHistoryEntry,
  LanSettings,
  LanIncomingRequest,
  LanProgress,
  LanTrustedDevice,
  LanPairRequest,
} from "../../lib/lan-transfer";

// 重导出各领域 DTO，使 bridge 内部只依赖本文件这一处来源。
export type {
  Phase,
  NetworkSettings,
  TunSettings,
  AppPolicy,
  PortConflict,
  SubscriptionDownload,
  SpeedSample,
  ProbeDelay,
};
export type {
  LanLocalDevice,
  LanDiscoveredDevice,
  LanTransferTask,
  LanHistoryEntry,
  LanSettings,
  LanIncomingRequest,
  LanProgress,
  LanTrustedDevice,
  LanPairRequest,
};

/** 连接模式：系统代理 / 虚拟网卡（TUN）/ 手动代理。对应 Rust 的连接模式入参。 */
export type ConnectionMode = "system" | "tun" | "manual";

/** 核心连接状态快照（connection_state / connect / disconnect 的返回）。 */
export type Snapshot = {
  mode?: ConnectionMode;
  phase: Phase;
  message: string;
  logs?: string[];
  blocked?: boolean;
  guarded?: boolean;
};

/** 设置应用级网络策略后的结果。 */
export type ApplicationPolicyResult = {
  policies: Record<string, AppPolicy>;
  applied: boolean;
  closed: number;
};

/** 测速进度事件的 payload（下行/上行共用）。 */
export type SpeedProgress = {
  mbps: number;
  bytes: number;
};

/** 连接进度事件的 payload。 */
export type ConnectionProgress = {
  stage: string;
};
