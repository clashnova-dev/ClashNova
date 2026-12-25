// The host's `vpn.*` calls and events (ios/App/VpnBridge.swift). Nothing else calls them.
import { host } from "nsh";

export type TunnelStatus = "disconnected" | "connecting" | "connected" | "disconnecting";

export interface TunnelState {
  status: TunnelStatus;
  /** Milliseconds since the epoch. */
  startedAt: number | null;
  /** Why the tunnel stopped. */
  error: string | null;
}

/** Bytes per second now, among the rest the core reports about once a second. */
export interface TunnelStats {
  uplink: number;
  downlink: number;
}

/** A batch of the core's log; `reset` replaces what was shown. */
export type LogEvent =
  | { type: "logs"; reset: boolean; entries: { level: number; message: string }[] }
  | { type: "defaultLevel"; level: number };

/** A connection as libbox describes it. */
export interface RawConnection {
  id: string;
  network: string;
  destination: string;
  domain: string;
  outbound: string;
  rule: string;
  uplink: number;
  downlink: number;
  uplinkTotal: number;
  downlinkTotal: number;
  /** Zero while open. */
  closedAt: number;
}

export interface ClashModes {
  modes: string[];
  current: string;
}

/** The keys of `TunnelController.ServiceOptions` the Flutter app sets. */
export interface ServiceOptions {
  onDemand: boolean;
  includeAllNetworks: boolean;
  excludeLocalNetworks: boolean;
  excludeAPNs: boolean;
}

export const vpn = {
  /** Starts the events and answers with the state now; listen before calling it. */
  observe: () => host.call<TunnelState>("vpn.observe"),
  /** Waits as long as it takes: the first time, iOS asks the user. */
  start: (config: string) => host.call<void>("vpn.start", { config }, { timeout: 0 }),
  stop: () => host.call<void>("vpn.stop"),
  setServiceOptions: (options: ServiceOptions) => host.call<void>("vpn.setServiceOptions", options),
  /** Null, or the core's words for a config it cannot run. */
  checkConfig: (config: string) => host.call<string | null>("vpn.checkConfig", { config }),
  selectOutbound: (groupTag: string, outboundTag: string) =>
    host.call<void>("vpn.selectOutbound", { groupTag, outboundTag }),
  /** A request through the node, in milliseconds. */
  measureNodeDelay: (tag: string) => host.call<number>("vpn.measureNodeDelay", { tag }),
  setClashMode: (mode: string) => host.call<void>("vpn.setClashMode", { mode }),
  closeConnection: (id: string) => host.call<void>("vpn.closeConnection", { id }),

  onState: (listener: (state: TunnelState) => void) => host.on("vpn.state", listener),
  onStats: (listener: (stats: TunnelStats) => void) => host.on("vpn.stats", listener),
  onLogs: (listener: (event: LogEvent) => void) => host.on("vpn.logs", listener),
  onConnections: (listener: (list: RawConnection[]) => void) => host.on("vpn.connections", listener),
  onClashMode: (listener: (modes: ClashModes) => void) => host.on("vpn.clashMode", listener),
};
