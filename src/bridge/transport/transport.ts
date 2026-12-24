// The transport abstraction: one signature and one set of types for invoke and listen, with the
// platform behind it (Tauri, the NSH shell's native extension, or the browser Mock).
//
// The domain API layer depends on this interface alone and never touches @tauri-apps/api, which is
// what keeps the transport and the business apart. The transport layer carries no business state,
// no business logic, no UI logic and no configuration persistence.

import type { CommandName, CommandResult, InvokeArgs } from "../contracts/commands";
import type { EventName, EventPayload } from "../contracts/events";

export type TransportKind = "tauri" | "mock" | "nsh";

/** The handle that cancels an event subscription. Calling it has to release the underlying
 * listener and every timer with it, or listeners pile up and memory leaks. */
export type Unlisten = () => void;

export interface Transport {
  readonly kind: TransportKind;
  /** Calls a backend command. CommandMap constrains the name, the arguments and the return type. */
  invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>>;
  /** Subscribes to a backend event, with EventMap constraining the payload type. It returns an
   * Unlisten so every subscription's lifetime is managed the same way. */
  listen<E extends EventName>(event: E, handler: (payload: EventPayload<E>) => void): Promise<Unlisten>;
}

/** A cancellable throttle: within the window only the newest value is kept, and the trailing
 * fire is what guarantees the last one is delivered. */
export interface Throttled<T> {
  run(value: T): void;
  cancel(): void;
}

/**
 * Keep-the-newest throttling: the first frame fires at once, and within the window only the
 * newest value is recorded and then emitted again at the window's end.
 * This fits frequent events like a speed test or transfer progress, where dropping the frames in
 * between changes nothing - but the last frame must never be dropped.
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

/** Wraps a frequent event channel in a throttled subscription. Unlistening clears the underlying
 * listener and the throttle timer together. */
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
