// 浏览器 Mock 传输实现：把 invoke 按命令名分发到各领域 mock 处理器，listen 为空实现（预览不推送事件）。
// 这是「Transport」接口的第二个实现，与 Tauri 传输完全隔离；预览与单元测试均可使用。

import { BridgeError, BridgeErrorCode } from "../contracts/errors";
import type { CommandName, CommandArgs, CommandResult, InvokeArgs } from "../contracts/commands";
import type { EventName, EventPayload } from "../contracts/events";
import type { Transport, Unlisten } from "./transport";
import { createMockState, type MockDeps, type MockHandler, type MockHandlers } from "../mock/state";
import { connectionMock } from "../mock/connection.mock";
import { profileMock } from "../mock/profile.mock";
import { logMock } from "../mock/log.mock";
import { networkMock } from "../mock/network.mock";
import { subscriptionMock } from "../mock/subscription.mock";
import { probeMock } from "../mock/probe.mock";
import { lanMock } from "../mock/lan.mock";

export function createMockTransport(deps: MockDeps): Transport {
  const state = createMockState();
  // 按领域组装处理器；各领域只贡献自己负责的命令，互不耦合。
  const handlers: MockHandlers = {
    ...connectionMock(state, deps),
    ...profileMock(state, deps),
    ...logMock(state),
    ...networkMock(state, deps),
    ...subscriptionMock(),
    ...probeMock(),
    ...lanMock(),
  };

  return {
    kind: "mock",
    invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>> {
      const handler = handlers[command] as MockHandler<C> | undefined;
      if (!handler) {
        // 内部错误（非用户文案）：所有命令都应在上面注册，契约测试已保证全覆盖，此处仅作防御。
        return Promise.reject(
          new BridgeError(BridgeErrorCode.CommandNotFound, `bridge mock: unregistered command ${command}`)
        );
      }
      // 分发器边界：命令与处理器参数的关联在此单点收窄，调用点已由 CommandMap 静态保证类型正确。
      return Promise.resolve(handler(args[0] as CommandArgs<C>));
    },
    async listen<E extends EventName>(_event: E, _handler: (payload: EventPayload<E>) => void): Promise<Unlisten> {
      return () => {};
    },
  };
}
