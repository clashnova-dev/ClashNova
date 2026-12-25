// The Tauri transport: it reaches the Rust core directly through @tauri-apps/api's invoke and
// listen. It forwards on the channel and holds no business logic; a backend error is rethrown
// untouched (the pass-through convention in contracts/errors.ts).

import type { Transport, Unlisten } from "./transport";
import type { CommandName, CommandResult, InvokeArgs } from "../contracts/commands";
import type { EventName, EventPayload } from "../contracts/events";

export async function createTauriTransport(): Promise<Transport> {
  // Load the Tauri API once and reuse it, instead of importing again on every invoke and listen.
  const [{ invoke }, { listen }] = await Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]);

  return {
    kind: "tauri",
    invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>> {
      // CommandMap already checks the name and the arguments statically at the call site, so this
      // is one controlled type bridge at the transport boundary, to fit Tauri invoke's generic
      // signature of Record<string, unknown>.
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
