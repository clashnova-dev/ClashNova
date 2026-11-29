// 日志领域 Mock：返回有界缓存中的模拟日志。

import { type MockState, type MockHandlers } from "./state";

export function logMock(state: MockState): MockHandlers {
  return {
    read_logs: () => state.logs.snapshot(),
  };
}
