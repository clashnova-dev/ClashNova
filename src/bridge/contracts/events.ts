// 事件契约：集中声明每个 IPC 事件通道的名称与 payload 类型。
//
// 与命令一样，事件通道名和 payload 形状在此唯一登记，业务代码不得散落 listen 的字符串通道名。

import type {
  Snapshot,
  ConnectionProgress,
  SpeedProgress,
  LanHistoryEntry,
  LanDiscoveredDevice,
  LanIncomingRequest,
  LanTransferTask,
  LanProgress,
  LanPairRequest,
} from "../generated/bindings";

/** 事件通道 → payload 映射。 */
export interface EventMap {
  "connection://state": Snapshot;
  "connection://progress": ConnectionProgress;
  "probe://speed": SpeedProgress;
  "probe://speed-up": SpeedProgress;
  "lan://text": LanHistoryEntry;
  "lan://devices": LanDiscoveredDevice[];
  "lan://incoming": LanIncomingRequest;
  "lan://transfer": LanTransferTask;
  "lan://progress": LanProgress;
  "lan://pair": LanPairRequest;
  "lan://sync": LanPairRequest;
}

export type EventName = keyof EventMap;
export type EventPayload<E extends EventName> = EventMap[E];

// 高频事件：这些通道只关心「最新值」，对中间帧做节流/合并不会影响最终结果
// （测速结束有权威结果覆盖，传输完成有独立的 transfer 事件兜底）。
// 连接状态、配对、入站请求、设备列表、文本等关键事件不在此列，必须逐条送达、禁止节流丢弃。
export const THROTTLED_EVENTS = [
  "probe://speed",
  "probe://speed-up",
  "lan://progress",
] as const satisfies readonly EventName[];
export type ThrottledEvent = (typeof THROTTLED_EVENTS)[number];
