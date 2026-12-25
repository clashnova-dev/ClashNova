// The log domain Mock: it returns the simulated log from the bounded buffer.

import { type MockState, type MockHandlers } from "./state";

export function logMock(state: MockState): MockHandlers {
  return {
    read_logs: () => state.logs.snapshot(),
  };
}
