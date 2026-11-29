// 传输层抽象：统一 invoke / listen 的签名与类型，隔离具体平台（Tauri / 浏览器 Mock）。
//
// Domain API 层只依赖本接口，不直接接触 @tauri-apps/api，从而实现「传输与业务解耦」。
// 传输层禁止承载任何业务状态、业务逻辑、UI 逻辑或配置持久化。

import type { CommandName, CommandResult, InvokeArgs } from "../contracts/commands";
import type { EventName, EventPayload } from "../contracts/events";

export type TransportKind = "tauri" | "mock";

/** 取消事件监听的句柄；调用后必须彻底释放底层监听与任何定时器，杜绝重复监听与内存泄漏。 */
export type Unlisten = () => void;

export interface Transport {
  readonly kind: TransportKind;
  /** 调用后端命令。命令名、参数、返回类型均由 CommandMap 强约束。 */
  invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>>;
  /** 订阅后端事件；payload 类型由 EventMap 强约束。返回 Unlisten 以统一生命周期管理。 */
  listen<E extends EventName>(event: E, handler: (payload: EventPayload<E>) => void): Promise<Unlisten>;
}

/** 带取消能力的节流器：窗口内只保留最新值，trailing 触发保证「最后一次」一定送达。 */
export interface Throttled<T> {
  run(value: T): void;
  cancel(): void;
}

/**
 * 「保留最新」节流：首帧立即触发，窗口内只记录最新值并在窗口末尾补发一次。
 * 适用于测速、传输进度等高频事件——丢弃中间帧不影响最终结果，但绝不丢弃最后一帧。
 */
export function throttleLatest<T>(fn: (value: T) => void, intervalMs: number): Throttled<T> {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { value: T } | null = null;

  const flush = () => {
    if (!pending) return;
    last = Date.now();
    const { value } = pending;
    pending = null;
    fn(value);
  };

  return {
    run(value: T) {
      pending = { value };
      const remaining = intervalMs - (Date.now() - last);
      if (remaining <= 0) {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        flush();
      } else if (!timer) {
        timer = setTimeout(() => {
          timer = undefined;
          flush();
        }, remaining);
      }
    },
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = null;
    },
  };
}

/** 对高频事件通道包一层节流监听；unlisten 时同时清理底层监听与节流定时器。 */
export async function listenThrottled<E extends EventName>(
  transport: Transport,
  event: E,
  intervalMs: number,
  handler: (payload: EventPayload<E>) => void
): Promise<Unlisten> {
  const throttled = throttleLatest<EventPayload<E>>(handler, intervalMs);
  const un = await transport.listen(event, payload => throttled.run(payload));
  return () => {
    throttled.cancel();
    un();
  };
}
