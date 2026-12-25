// Node ordering and the latency test (AppState.testLatencies and lib/core/latency.dart).
import { computed, signal } from "nsh";
import { tcpPing } from "../services/tcpPing.ts";
import { connected, notice } from "./app.ts";
import {
  cancelProbe,
  latencies,
  probeAllFailed,
  probeCancelled,
  probeDone,
  probeTotal,
  resetProbeCancel,
  testing,
  tunnelNodesChanged,
  tunnelSubscription,
} from "./probe.ts";
import { activeNodes, activeSubKey, currentSub, refreshSubscription, subKey, type ProxyNode } from "./subscriptions.ts";
import { measureThroughTunnel } from "./tunnel.ts";

const latencyTimeout = -1;
const latencyFailed = -2;

export type NodeSort = "default" | "latency";
export const nodeSort = signal<NodeSort>("default");

/** Untested and failed nodes sink to the bottom when sorting by latency. */
export const sortedNodes = computed(() => {
  const list = activeNodes();
  if (nodeSort() !== "latency") return list;
  const delays = latencies();
  const value = (node: ProxyNode) => {
    const delay = delays[node.id];
    return delay === undefined || delay < 0 ? Number.MAX_SAFE_INTEGER : delay;
  };
  return [...list].sort((a, b) => value(a) - value(b));
});

const abbreviations: Record<string, string> = {
  shadowsocks: "SS",
  vmess: "VM",
  vless: "VL",
  trojan: "TR",
  hysteria2: "HY",
  hysteria: "HY",
  tuic: "TU",
  socks: "S5",
  http: "HT",
  wireguard: "WG",
  anytls: "AT",
};

/** The two characters on a node's chip (`NodeView.chipCode`). */
export function chipCode(type: string): string {
  return abbreviations[type] ?? (type ? type.slice(0, 2).toUpperCase() : "··");
}

/** Protocols that listen on UDP only: a TCP handshake to their port always fails. */
const usesUdp = (type: string) => ["hysteria", "hysteria2", "hy2", "tuic", "wireguard"].includes(type.toLowerCase());

/** The tunnel no longer matches the list on screen, so a test through it would mislead. */
export const probeNeedsReconnect = computed(() => {
  if (!connected()) return false;
  const tunnel = tunnelSubscription();
  return tunnelNodesChanged() || (tunnel !== null && tunnel !== currentSub()?.url);
});

export function refreshActive() {
  const sub = currentSub();
  return sub ? refreshSubscription(subKey(sub)) : Promise.resolve();
}

function withDeadline(measure: Promise<number>, ms: number): Promise<number> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(latencyTimeout), ms);
    measure.then(
      delay => {
        clearTimeout(timer);
        resolve(delay);
      },
      () => {
        clearTimeout(timer);
        resolve(latencyFailed);
      }
    );
  });
}

/** Starts a test of the current subscription's nodes, or stops the one running. Connected, each node
 * answers a request through the tunnel; disconnected, each TCP node gets a handshake and UDP-only
 * ones are left alone. */
export async function testLatencies() {
  if (testing()) {
    cancelProbe();
    return;
  }
  if (probeNeedsReconnect()) {
    notice.set({ key: "msg.probeReconnect" });
    return;
  }
  const list = activeNodes().filter(node => node.host && node.port !== null);
  if (!list.length) {
    notice.set({ key: "msg.noTestable" });
    return;
  }
  const through = connected();
  const measure = through ? list : list.filter(node => !usesUdp(node.type));
  const skipped = through ? [] : list.filter(node => usesUdp(node.type));
  const subscription = activeSubKey();
  resetProbeCancel();
  const cancelled = () => probeCancelled() || subscription !== activeSubKey() || connected() !== through;
  testing.set(true);
  probeAllFailed.set(false);
  probeDone.set(0);
  probeTotal.set(measure.length);
  if (skipped.length) {
    const next = { ...latencies() };
    for (const node of skipped) delete next[node.id];
    latencies.set(next);
  }
  let cursor = 0;
  let succeeded = 0;
  // Eight at a time; a slow node does not hold the others up.
  const worker = async () => {
    while (!cancelled() && cursor < measure.length) {
      const node = measure[cursor++]!;
      const measured = through ? measureThroughTunnel(node.id) : tcpPing(node.host!, node.port!);
      const delay = await withDeadline(measured, 16_000);
      if (cancelled()) return;
      if (delay >= 0) succeeded++;
      latencies.set({ ...latencies(), [node.id]: delay });
      probeDone.set(probeDone() + 1);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(8, measure.length) }, worker));
    if (cancelled()) return;
    probeAllFailed.set(through && measure.length > 1 && succeeded === 0);
    if (probeAllFailed()) notice.set({ key: "msg.allFailed", values: { total: measure.length } });
    else notice.set({ key: skipped.length ? "msg.udpTestNeedsConnection" : "msg.testDone" });
  } finally {
    testing.set(false);
    resetProbeCancel();
  }
}
