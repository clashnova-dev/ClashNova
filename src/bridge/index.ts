// Bridge 入口：只负责「初始化 + 依赖注入 + 模块组装」，不含任何业务状态或业务逻辑。
//
// 分层结构：
//   transport/  传输层（Tauri / Mock，二者完全隔离，由 transport.factory 按平台选择）
//   api/        领域 API（基于 Transport，按 connection/network/subscription/probe/lan/profile/log 拆分）
//   contracts/  命令、事件、错误契约
//   generated/  IPC DTO 单一事实来源
//   mock/       各领域浏览器 Mock 实现

import { createTransport } from "./transport/transport.factory";
import { createConnectionApi, type ConnectionApi } from "./api/connection.api";
import { createProfileApi, type ProfileApi } from "./api/profile.api";
import { createNetworkApi, type NetworkApi } from "./api/network.api";
import { createSubscriptionApi, type SubscriptionApi } from "./api/subscription.api";
import { createProbeApi, type ProbeApi } from "./api/probe.api";
import { createLanApi, type LanApi } from "./api/lan.api";
import { createLogApi, type LogApi } from "./api/log.api";
import type { MockDeps } from "./mock/state";

/** 宿主（connection store）注入给 bridge 的依赖，仅浏览器 Mock 需要。 */
export type BridgeDeps = MockDeps;

/** 分层后的 Bridge 门面：按业务领域组织，各领域接口独立、强类型、可单独测试。 */
export interface Bridge {
  connection: ConnectionApi;
  profile: ProfileApi;
  network: NetworkApi;
  subscription: SubscriptionApi;
  probe: ProbeApi;
  lan: LanApi;
  log: LogApi;
}

export function createBridge(deps: BridgeDeps): { bridge(): Promise<Bridge> } {
  let instance: Bridge | null = null;
  let pending: Promise<Bridge> | null = null;

  // 组装：选择传输实现，再把同一个 transport 注入所有领域 API。
  async function build(): Promise<Bridge> {
    const transport = await createTransport(deps);
    return {
      connection: createConnectionApi(transport),
      profile: createProfileApi(transport),
      network: createNetworkApi(transport),
      subscription: createSubscriptionApi(transport),
      probe: createProbeApi(transport),
      lan: createLanApi(transport),
      log: createLogApi(transport),
    };
  }

  // 并发安全的延迟初始化：首个调用触发构建，并发调用复用同一个 pending；
  // 成功后缓存为单例，失败则清空 pending 以便后续重试，杜绝重复构建。
  async function bridge(): Promise<Bridge> {
    if (instance) return instance;
    if (!pending) {
      pending = build().then(
        built => (instance = built),
        error => {
          pending = null;
          throw error;
        }
      );
    }
    return pending;
  }

  return { bridge };
}

export type { ConnectionApi, ProfileApi, NetworkApi, SubscriptionApi, ProbeApi, LanApi, LogApi };
export type { Snapshot } from "./generated/bindings";
