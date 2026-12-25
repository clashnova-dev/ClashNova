// The browser Mock transport: invoke is dispatched by command name to each domain's mock handler,
// and listen does nothing, because the preview pushes no events.
// This is the second implementation of the Transport interface, fully isolated from the Tauri one,
// and both the preview and the unit tests use it.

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
  // Assemble the handlers per domain: each contributes only its own commands, and none is coupled
  // to another.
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
        // An internal error, not something a user reads: every command should be registered
        // above, the contract test already covers them all, and this is only the guard.
        return Promise.reject(
          new BridgeError(BridgeErrorCode.CommandNotFound, `bridge mock: unregistered command ${command}`)
        );
      }
      // The dispatcher's boundary: tying a command to its handler's argument is narrowed here
      // alone, since CommandMap already makes the call sites type-correct statically.
      return Promise.resolve(handler(args[0] as CommandArgs<C>));
    },
    async listen<E extends EventName>(_event: E, _handler: (payload: EventPayload<E>) => void): Promise<Unlisten> {
      return () => {};
    },
  };
}
