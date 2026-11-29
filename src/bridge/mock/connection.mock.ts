// 连接领域 Mock：用状态机在内存中模拟「无核心」的连接行为（与桌面端行为语义一致）。

import { reduce } from "../../lib/connection";
import { mockSnapshot, type MockState, type MockDeps, type MockHandlers } from "./state";

export function connectionMock(state: MockState, deps: MockDeps): MockHandlers {
  return {
    connection_state: () => mockSnapshot(state),
    connect: () => {
      // 预览环境没有真实核心：走「启动 → 拉起 → 失败」路径，得到 FAILED 快照。
      state.phase = reduce(state.phase === "FAILED" ? "FAILED" : "IDLE", "start");
      state.phase = reduce(state.phase, "core_spawned");
      state.phase = reduce(state.phase, "fail");
      state.note = "preview.cannotConnect";
      state.logs.push(deps.logLine(state.note));
      return mockSnapshot(state);
    },
    disconnect: () => {
      if (state.phase !== "FAILED" && state.phase !== "IDLE") state.phase = reduce(state.phase, "stop");
      if (state.phase === "DISCONNECTING") state.phase = reduce(state.phase, "stopped");
      if (state.phase === "FAILED") state.phase = reduce(state.phase, "stop");
      state.note = "status.disconnected";
      state.logs.push(deps.logLine(state.note));
      return mockSnapshot(state);
    },
    set_connection_mode: () => {},
    // 预览无运行中的核心，节点切换为空操作。
    select_node: () => {},
  };
}
