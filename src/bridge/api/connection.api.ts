// 连接领域 API：核心连接状态的读取、连接/断开、模式切换、节点热切换，以及状态/进度事件订阅。

import type { Transport, Unlisten } from "../transport/transport";
import type { Snapshot, ConnectionMode } from "../generated/bindings";

export interface ConnectionApi {
  /** 读取当前连接状态快照。 */
  state(): Promise<Snapshot>;
  /** 以指定模式连接，返回最新状态快照。 */
  connect(mode: ConnectionMode): Promise<Snapshot>;
  /** 断开连接，返回最新状态快照。 */
  disconnect(): Promise<Snapshot>;
  /** 设置连接模式；在线系统代理/TUN 交接由后端保护，config 保留当前节点选择。 */
  setMode(mode: ConnectionMode, config?: string): Promise<void>;
  /** 在运行中的核心上热切换出口节点（Clash 选择器），保持连接不中断。 */
  selectNode(tag: string, selector?: string): Promise<void>;
  /** 订阅连接状态推送。关键事件，逐条送达、不节流。 */
  onState(cb: (snapshot: Snapshot) => void): Promise<Unlisten>;
  /** 订阅连接进度阶段推送。 */
  onProgress(cb: (stage: string) => void): Promise<Unlisten>;
}

export function createConnectionApi(transport: Transport): ConnectionApi {
  return {
    state: () => transport.invoke("connection_state"),
    connect: mode => transport.invoke("connect", { mode }),
    disconnect: () => transport.invoke("disconnect"),
    setMode: (mode, config) =>
      transport.invoke("set_connection_mode", config === undefined ? { mode } : { mode, config }),
    selectNode: (tag, selector) =>
      transport.invoke("select_node", selector === undefined ? { tag } : { tag, selector }),
    onState: cb => transport.listen("connection://state", cb),
    onProgress: cb => transport.listen("connection://progress", payload => cb(payload.stage)),
  };
}
