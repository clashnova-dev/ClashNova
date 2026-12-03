import type { ServiceResult } from "../../lib/quality-services";
// 测速领域 API：延迟探测、批量测速会话、下行/上行测速，及测速进度事件（高频，已节流）。

import { listenThrottled, type Transport, type Unlisten } from "../transport/transport";
import type { ProbeDelay, SpeedSample } from "../generated/bindings";

/** 测速进度节流窗口（毫秒）：约 10fps，足够平滑且显著降低回调频率。 */
const SPEED_PROGRESS_INTERVAL = 100;

export interface ProbeApi {
  /** 直连探测单个节点延迟。 */
  node(host: string, port: number): Promise<number>;
  /** 用给定配置开启一个隔离测速会话，返回会话 ID。 */
  begin(config: string, tags: string[]): Promise<string>;
  /** 测量指定出口标签的延迟。 */
  delay(session: string, tag: string): Promise<ProbeDelay>;
  /** 通过指定节点的隔离入站检测服务，不经过当前系统代理。 */
  unlock(session: string, tag: string, services: string[]): Promise<{ items: ServiceResult[]; cancelled: boolean }>;
  /** 下行测速。 */
  speed(session: string, tag: string): Promise<SpeedSample>;
  /** 上行测速。 */
  speedUp(session: string, tag: string): Promise<SpeedSample>;
  /** 结束测速会话。 */
  end(session: string): Promise<void>;
  /** 订阅下行测速进度（已节流，末帧必达）。 */
  onSpeedProgress(cb: (progress: { mbps: number; bytes: number }) => void): Promise<Unlisten>;
  /** 订阅上行测速进度（已节流，末帧必达）。 */
  onSpeedUpProgress(cb: (progress: { mbps: number; bytes: number }) => void): Promise<Unlisten>;
}

export function createProbeApi(transport: Transport): ProbeApi {
  return {
    node: (host, port) => transport.invoke("probe_node", { host, port }),
    begin: (config, tags) => transport.invoke("begin_probe", { config, tags }),
    unlock: (session, tag, services) => transport.invoke("probe_unlock", { session, tag, services }),
    delay: (session, tag) => transport.invoke("probe_delay", { session, tag }),
    speed: (session, tag) => transport.invoke("probe_speed", { session, tag }),
    speedUp: (session, tag) => transport.invoke("probe_speed_up", { session, tag }),
    end: session => transport.invoke("end_probe", { session }),
    onSpeedProgress: cb => listenThrottled(transport, "probe://speed", SPEED_PROGRESS_INTERVAL, cb),
    onSpeedUpProgress: cb => listenThrottled(transport, "probe://speed-up", SPEED_PROGRESS_INTERVAL, cb),
  };
}
