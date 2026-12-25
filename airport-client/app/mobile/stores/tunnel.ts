// The connection part of AppState over `SingBoxCore` (lib/core/sing_box_core.dart): connecting and
// disconnecting, and what the running tunnel reports.
import { computed, host, signal } from "nsh";
import { buildConnection, clearConnection, commitConnection, selectOutbound } from "../core/index.ts";
import { AppError, errorText } from "../errors.ts";
import {
  vpn,
  type ClashModes,
  type RawConnection,
  type TunnelState,
  type TunnelStats,
  type TunnelStatus,
} from "../services/vpn.ts";
import {
  activeConnectionCount,
  busy,
  connected,
  connecting,
  coreReady,
  mode,
  notice,
  phase,
  setMode,
  speed,
  uptimeSeconds,
  type Phase,
  type RouteMode,
} from "./app.ts";
import { addCoreLogs } from "./logs.ts";
import { perAppSelection } from "./perApp.ts";
import { cancelProbe, clearProbeResults, testing, tunnelNodesChanged, tunnelSubscription } from "./probe.ts";
import { ruleSets } from "./ruleSets.ts";
import { bypassLan, dnsHijack, recoverNetwork, tunIpv6, tunMtu, tunStack } from "./settings.ts";
import { activeNodes, chain, currentSub, resolveProfile, selectedNodeId } from "./subscriptions.ts";

/** `SingBoxConnection`: the fields the connections page shows. */
export interface Connection {
  id: string;
  network: string;
  destination: string;
  domain: string;
  outbound: string;
  rule: string;
  uploadSpeed: number;
  downloadSpeed: number;
  uploadTotal: number;
  downloadTotal: number;
  /** Milliseconds since the epoch; null while the connection is open. */
  closedAt: number | null;
}

export const connections = signal<Connection[]>([]);

/** The mode the running tunnel is in; empty before it says. */
const clashMode = signal("");
let clashModes: string[] = [];
/** What the mode control shows: the live mode when connected, else the preferred one. */
export const currentMode = computed(() => (connected() && clashMode() ? clashMode() : mode()));

/** The last state the host sent. */
let state: TunnelState = { status: "disconnected", startedAt: null, error: null };
const watchers = new Set<(next: TunnelState) => void>();

// ---- what the tunnel reports ----

const phases: Record<TunnelStatus, Phase> = {
  connected: "connected",
  connecting: "connecting",
  disconnecting: "disconnecting",
  disconnected: "idle",
};

let connectedSince: number | null = null;
let uptimeTimer: ReturnType<typeof setInterval> | undefined;

function stopUptime() {
  clearInterval(uptimeTimer);
  uptimeTimer = undefined;
  connectedSince = null;
  uptimeSeconds.set(0);
}

function handleState(next: TunnelState) {
  state = next;
  const previous = phase();
  let now = phases[next.status];
  // Results measured by TCP cannot stand once the tunnel is up, nor the other way round.
  if (previous !== now && (previous === "connected" || now === "connected")) clearProbeResults();
  else if (testing() && previous !== now) cancelProbe();
  if (now === "connected") {
    if (tunnelSubscription() === null) tunnelSubscription.set(currentSub()?.url ?? null);
    connectedSince ??= Date.now();
    uptimeTimer ??= setInterval(() => uptimeSeconds.set(Math.floor((Date.now() - connectedSince!) / 1000)), 1000);
    notice.set({ key: "msg.vpnConnected" });
  } else {
    stopUptime();
    // A failed start is often followed by another "connecting" from the system's own reconnect.
    // The failure stays on screen until the tunnel comes up or the user starts again.
    if (previous === "failed" && now === "connecting" && !busy()) {
      now = "failed";
    } else if ((now === "idle" || now === "failed") && next.error !== null) {
      now = "failed";
      notice.set({ key: "msg.vpnStopped", values: { error: next.error } });
    }
  }
  phase.set(now);
  for (const watch of watchers) watch(next);
}

function handleStats(stats: TunnelStats) {
  speed.set({ up: stats.uplink, down: stats.downlink });
}

function handleConnections(list: RawConnection[]) {
  connections.set(
    list.map(item => ({
      id: item.id,
      network: item.network,
      destination: item.destination,
      domain: item.domain,
      outbound: item.outbound,
      rule: item.rule,
      uploadSpeed: item.uplink,
      downloadSpeed: item.downlink,
      uploadTotal: item.uplinkTotal,
      downloadTotal: item.downlinkTotal,
      closedAt: item.closedAt > 0 ? item.closedAt : null,
    }))
  );
  activeConnectionCount.set(list.filter(item => !(item.closedAt > 0)).length);
}

function applyMode(next: string) {
  vpn.setClashMode(next).catch(() => {
    // The config has no such mode; the preference stays.
  });
}

function handleClashMode(modes: ClashModes) {
  clashModes = modes.modes;
  if (modes.current) clashMode.set(modes.current);
  // The preferred mode is applied as soon as the tunnel offers it.
  if (connected() && clashModes.includes(mode()) && clashMode() !== mode()) applyMode(mode());
}

/** `_initCore`: listens to the tunnel and reads its state. */
export async function startCore() {
  vpn.onState(handleState);
  vpn.onStats(handleStats);
  vpn.onLogs(addCoreLogs);
  vpn.onConnections(handleConnections);
  vpn.onClashMode(handleClashMode);
  try {
    const first = await vpn.observe();
    coreReady.set(true);
    handleState(first);
    void applyRecover(recoverNetwork());
  } catch (error) {
    notice.set({ key: "msg.initFailed", values: { error: errorText(error) } });
  }
}

/** `SingBoxCore.applyRecover`: iOS reconnects on demand on any network. */
export async function applyRecover(enabled: boolean) {
  await vpn
    .setServiceOptions({
      onDemand: enabled,
      includeAllNetworks: false,
      excludeLocalNetworks: true,
      excludeAPNs: true,
    })
    .catch(() => {});
}

// ---- connecting ----

const startTimeout = 30_000;
/** iOS reports `disconnected` with no error while it saves the profile, then `connecting` again. */
const disconnectGrace = 2_000;

/** The start being waited for, so that a disconnect can end the wait. `taken` settles once the host
 * answered the start request. */
let pending: { cancel(): void; taken: Promise<void> } | null = null;

/** `_StartWaiter`: settles when the tunnel connected, or when the start failed. */
function startWaiter(before: TunnelState) {
  let sawActive = false;
  let requested = false;
  let earlyError: string | null = null;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const outcome = new Promise<void>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  // Nobody may be waiting yet when it fails.
  outcome.catch(() => {});
  const fail = (message: string | null) => reject(new Error(message ?? "The tunnel stopped before it connected."));
  const settleGrace = () => {
    clearTimeout(grace);
    grace = undefined;
  };
  const watch = (next: TunnelState) => {
    switch (next.status) {
      case "connected":
        settleGrace();
        resolve();
        break;
      case "connecting":
      case "disconnecting":
        settleGrace();
        sawActive = true;
        break;
      case "disconnected":
        // Until the tunnel became active or the host took the request, a plain "disconnected"
        // belongs to the previous session.
        if (sawActive || requested) {
          if (next.error) {
            settleGrace();
            fail(next.error);
          } else {
            grace ??= setTimeout(() => fail(earlyError), disconnectGrace);
          }
        } else if (next.error !== null && next.error !== before.error) {
          earlyError = next.error;
        }
    }
  };
  watchers.add(watch);
  return {
    /** The host took the start request. */
    async requested() {
      requested = true;
      if (earlyError !== null) fail(earlyError);
      limit = setTimeout(
        () => reject(new Error(`The tunnel did not connect within ${startTimeout / 1000} s.`)),
        startTimeout
      );
      await outcome;
    },
    cancel: () => reject(new Error("The connection request was superseded.")),
    dispose() {
      settleGrace();
      clearTimeout(limit);
      watchers.delete(watch);
    },
  };
}

async function startConnect() {
  if (phase() !== "idle" && phase() !== "failed") return;
  if (!coreReady()) {
    phase.set("failed");
    notice.set({ key: "msg.coreNotReady" });
    return;
  }
  const sub = currentSub();
  if (!sub) {
    notice.set({ key: "msg.addSubFirst" });
    return;
  }
  busy.set(true);
  phase.set("preparing");
  notice.set({ key: "msg.preparing", values: { name: sub.name } });
  try {
    const profile = await resolveProfile(sub);
    tunnelSubscription.set(sub.url);
    tunnelNodesChanged.set(false);
    notice.set({ key: "msg.requestingVpn" });
    const ruleRoot = await host.call<string>("app.ruleRoot");
    const ruleFiles = await host.call<string[]>("app.ruleNames");
    const selected = activeNodes().some(node => node.id === selectedNodeId()) ? selectedNodeId() : null;
    const config = buildConnection({
      profile,
      chain: chain(),
      selected: selected || null,
      stack: tunStack(),
      mtu: tunMtu(),
      ipv6: tunIpv6(),
      dnsHijack: dnsHijack(),
      bypassLan: bypassLan(),
      perApp: await perAppSelection(),
      ruleSets: JSON.stringify(ruleSets()),
      ruleRoot,
      ruleFiles,
    });
    const waiter = startWaiter(state);
    const request = vpn.start(config);
    const run = { cancel: waiter.cancel, taken: request.catch(() => {}) };
    pending = run;
    try {
      await request;
      await waiter.requested();
      commitConnection();
    } finally {
      waiter.dispose();
      if (pending === run) pending = null;
    }
  } catch (error) {
    phase.set("failed");
    notice.set({ key: "msg.connectFailed", values: { error: errorText(error) } });
  } finally {
    busy.set(false);
  }
}

async function disconnect() {
  busy.set(true);
  try {
    const run = pending;
    run?.cancel();
    // As in the plugin, a stop does not overtake the start it ends.
    await run?.taken;
    await vpn.stop();
    clearConnection();
    tunnelSubscription.set(null);
    tunnelNodesChanged.set(false);
    notice.set({ key: "msg.disconnected" });
  } catch (error) {
    phase.set("failed");
    notice.set({ key: "msg.disconnectFailed", values: { error: errorText(error) } });
  } finally {
    busy.set(false);
  }
}

/** Resolves once the tunnel has stopped, or after ten seconds. */
function stopped(): Promise<void> {
  if (state.status === "disconnected") return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(limit);
      watchers.delete(watch);
      resolve();
    };
    const watch = (next: TunnelState) => {
      if (next.status === "disconnected") done();
    };
    const limit = setTimeout(done, 10_000);
    watchers.add(watch);
  });
}

/** `AppState.reconnect`: a running tunnel takes a changed config. */
export async function reconnect() {
  if (!(connected() || connecting())) return;
  await disconnect();
  await stopped();
  await new Promise(resolve => setTimeout(resolve, 400));
  await startConnect();
}

/** The connect button and the dial. */
export async function toggleConnect() {
  if (busy()) return;
  if (connected() || connecting()) await disconnect();
  else await startConnect();
}

// ---- while connected ----

/** `selectNode` with the tunnel up: the running groups switch over, or it reconnects for
 * automatic selection. */
export async function applySelection(previous: string) {
  const selected = activeNodes().find(node => node.id === selectedNodeId());
  if (!selected) {
    await reconnect();
    return;
  }
  try {
    for (const [group, member] of selectOutbound(selected.id)) await vpn.selectOutbound(group, member);
  } catch (error) {
    selectedNodeId.set(previous);
    notice.set({ text: errorText(error) });
  }
}

/** `setMode`: remembered for the next connection, and applied to a running one. */
export function setRouteMode(next: RouteMode) {
  setMode(next);
  if (connected() && clashModes.includes(next)) applyMode(next);
}

export async function closeConnection(id: string) {
  await vpn.closeConnection(id);
}

/** A request through the node, in milliseconds. */
export function measureThroughTunnel(tag: string): Promise<number> {
  if (!coreReady()) return Promise.reject(new AppError("msg.coreNotReady"));
  return vpn.measureNodeDelay(tag);
}
