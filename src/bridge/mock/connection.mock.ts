// The connection domain Mock: a state machine that simulates, in memory, how connecting behaves
// with no core, matching what the desktop app does.

import { reduce } from "../../lib/connection";
import { mockSnapshot, type MockState, type MockDeps, type MockHandlers } from "./state";

export function connectionMock(state: MockState, deps: MockDeps): MockHandlers {
  return {
    connection_state: () => mockSnapshot(state),
    connect: () => {
      // The preview has no real core, so it follows start, bring up, fail, and ends on a FAILED
      // snapshot.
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
    // With no core running in the preview, switching node does nothing.
    select_node: () => {},
  };
}
