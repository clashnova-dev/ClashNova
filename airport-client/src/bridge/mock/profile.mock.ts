// The profile domain Mock: it simulates what saving and clearing a config do to the preview's
// state and its log.

import { type MockState, type MockDeps, type MockHandlers } from "./state";

export function profileMock(state: MockState, deps: MockDeps): MockHandlers {
  return {
    save_profile: () => {
      state.note = "preview.profileSaved";
      state.logs.push(deps.logLine(state.note));
    },
    mirror_profile: () => {
      state.logs.push(deps.logLine("preview.profileSaved"));
    },
    clear_profile: () => {
      state.phase = "IDLE";
      state.note = "preview.profileCleared";
      state.logs.clear();
    },
  };
}
