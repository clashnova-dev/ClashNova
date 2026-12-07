// The connection domain API: reading the core's connection state, connecting and disconnecting,
// switching mode, switching node hot, and subscribing to the state and progress events.

import type { Transport, Unlisten } from "../transport/transport";
import type { Snapshot, ConnectionMode } from "../generated/bindings";

export interface ConnectionApi {
  /** Reads a snapshot of the current connection state. */
  state(): Promise<Snapshot>;
  /** Connects in a given mode and returns the newest state snapshot. */
  connect(mode: ConnectionMode): Promise<Snapshot>;
  /** Disconnects and returns the newest state snapshot. */
  disconnect(): Promise<Snapshot>;
  /** Sets the connection mode. The backend protects the live handover between system proxy and
   * TUN, and config keeps the node currently selected. */
  setMode(mode: ConnectionMode, config?: string): Promise<void>;
  /** Switches the exit node on the running core through the Clash selector, without dropping the
   * connection. */
  selectNode(tag: string, selector?: string): Promise<void>;
  /** Subscribes to connection state pushes. These matter, so every one is delivered and nothing
   * is throttled. */
  onState(cb: (snapshot: Snapshot) => void): Promise<Unlisten>;
  /** Subscribes to the connection progress phases. */
  onProgress(cb: (stage: string) => void): Promise<Unlisten>;
}

export function createConnectionApi(transport: Transport): ConnectionApi {
  return {
    state: () => transport.invoke("connection_state"),
    connect: mode => transport.invoke("connect", { mode }),
    disconnect: () => transport.invoke("disconnect"),
    setMode: (mode, config) =>
      transport.invoke("set_connection_mode", config === undefined ? { mode } : { mode, config }),
    selectNode: (tag, selector) =>
      transport.invoke("select_node", selector === undefined ? { tag } : { tag, selector }),
    onState: cb => transport.listen("connection://state", cb),
    onProgress: cb => transport.listen("connection://progress", payload => cb(payload.stage)),
  };
}
