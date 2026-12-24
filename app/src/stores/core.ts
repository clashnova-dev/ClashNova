// The connection's state, shared by the pages (src/stores/core.ts of the Tauri shell).
import { signal } from "nsh";
import type { ConnectionMode, NetworkSettings } from "../../../src/bridge/generated/bindings.ts";
import type { Phase } from "../../../src/lib/connection.ts";

export const phase = signal<Phase>("IDLE");
/** One operation at a time, whether it changes the connection or the subscription list. */
export const busy = signal(false);
export const connectionAction = signal<"connect" | "disconnect" | null>(null);
/** The stage of a connect in flight, as a message key. */
export const connectionProgress = signal("");
/** The kill switch is blocking the network until the tunnel recovers or is released. */
export const guardBlocking = signal(false);
/** The kill switch armed successfully. */
export const guardArmed = signal(false);
export const connectionMode = signal<ConnectionMode>("system");
export const cancelRequested = signal(false);
/** The network settings the core holds, once read. */
export const networkSettings = signal<NetworkSettings | null>(null);

export const connected = () => phase() === "CONNECTED" || phase() === "RECONNECTING";
