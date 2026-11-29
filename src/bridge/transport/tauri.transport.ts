// Tauri 传输实现：通过 @tauri-apps/api 的 invoke / listen 直达 Rust 核心。
// 仅负责通道转发，不含任何业务逻辑；后端错误原样向上抛出（见 contracts/errors.ts 的透传约定）。

import type { Transport, Unlisten } from "./transport";
import type { CommandName, CommandResult, InvokeArgs } from "../contracts/commands";
import type { EventName, EventPayload } from "../contracts/events";

export async function createTauriTransport(): Promise<Transport> {
  // 一次性加载 Tauri API，后续调用复用，避免每次 invoke/listen 都重新 import。
  const [{ invoke }, { listen }] = await Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]);

  return {
    kind: "tauri",
    invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>> {
      // 命令名与参数已由 CommandMap 在调用点静态校验；此处仅在传输边界做一次受控类型桥接，
      // 以适配 Tauri invoke 的通用签名（Record<string, unknown>）。
      return invoke(command, args[0] as Record<string, unknown> | undefined) as Promise<CommandResult<C>>;
    },
    async listen<E extends EventName>(event: E, handler: (payload: EventPayload<E>) => void): Promise<Unlisten> {
      const un = await listen<EventPayload<E>>(event, e => handler(e.payload));
      return () => {
        un();
      };
    },
  };
}
