// The event contract: every IPC event channel's name and payload type, declared in one place.
//
// As with the commands, a channel's name and payload shape are registered here and nowhere else,
// and business code must not scatter listen's string channel names around.

import type {
  Snapshot,
  ConnectionProgress,
  SpeedProgress,
  LanHistoryEntry,
  LanDiscoveredDevice,
  LanIncomingRequest,
  LanTransferTask,
  LanProgress,
  LanPairRequest,
} from "../generated/bindings";

/** Event channel to payload. */
export interface EventMap {
  "connection://state": Snapshot;
  "connection://progress": ConnectionProgress;
  "probe://speed": SpeedProgress;
  "probe://speed-up": SpeedProgress;
  "lan://text": LanHistoryEntry;
  "lan://devices": LanDiscoveredDevice[];
  "lan://incoming": LanIncomingRequest;
  "lan://transfer": LanTransferTask;
  "lan://progress": LanProgress;
  "lan://pair": LanPairRequest;
  "lan://sync": LanPairRequest;
}

export type EventName = keyof EventMap;
export type EventPayload<E extends EventName> = EventMap[E];

// The frequent events. These channels care only about the newest value, so throttling or
// coalescing the frames in between changes nothing in the end: a finished speed test is overwritten
// by its authoritative result, and a finished transfer has its own transfer event as a backstop.
// The events that matter - connection state, pairing, an incoming request, the device list, text -
// are not on this list: every one of them has to be delivered, and throttling may not drop any.
export const THROTTLED_EVENTS = [
  "probe://speed",
  "probe://speed-up",
  "lan://progress",
] as const satisfies readonly EventName[];
export type ThrottledEvent = (typeof THROTTLED_EVENTS)[number];
