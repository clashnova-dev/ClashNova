// The subscription in use and its nodes, with the names and figures derived from them
// (src/stores/nodes.ts, chain.ts and the node half of ui.ts in the Tauri shell).
import { batch, signal } from "nsh";
import {
  AUTOMATIC_NODE_ID,
  AUTOMATIC_OUTBOUND_TAG,
  automaticLatencies,
  outboundTag,
} from "../../../src/lib/automatic-selection.ts";
import { regionCode } from "../../../src/lib/regions.ts";
import type { ChainGroup } from "../../../src/types/chain.ts";
import type { Node } from "../../../src/types/node.ts";
import type { Text } from "../../../src/i18n/index.ts";
import type { AutomaticSelection, ProbeState } from "../../../src/types/probe.ts";
import type { Tone } from "../../../src/types/ui.ts";
import { t } from "../i18n.ts";
import { system } from "../native.ts";
import { connected, phase } from "./core.ts";
import { selections, savePreferences } from "./preferences.ts";

/** The subscription whose config the core holds, and that config's source. Empty without one. */
export const profileId = signal("");
export const rawProfile = signal("");
/** An added subscription, or the plan of a signed-in account. */
export const profileKind = signal<"external" | "airport">("external");
export const nodes = signal<Node[]>([]);
export const selectedNode = signal("");
/** Node ids from entry to exit; fewer than two is no chain. */
export const chain = signal<string[]>([]);
export const chainGroups = signal<ChainGroup[]>([]);
export const latencies = signal<Record<string, number>>({});
/** The first request's time where `latencies` holds the second, and whether it could warm up. */
export const coldLatencies = signal<Record<string, number>>({});
export const warmedLatencies = signal<Record<string, boolean>>({});
export const probeStates = signal<Record<string, ProbeState>>({});
export const probeErrors = signal<Record<string, Text>>({});
export const automaticSelection = signal<AutomaticSelection | null>(null);

export const chainActive = () => chain().length >= 2;
export const chainSummary = () =>
  chain()
    .map(id => nodes().find(node => node.id === id)?.name || id)
    .join(" → ");

/** The node a subscription had last time, if it still has it. */
export function cachedNode(candidates: Node[], id: string) {
  const cached = selections.nodes[id];
  if (cached === AUTOMATIC_NODE_ID && candidates.some(node => node.agentOnline)) return AUTOMATIC_NODE_ID;
  return candidates.find(node => node.id === cached && node.agentOnline)?.id ?? "";
}
/** Its applied chain, without hops that are gone. */
export function cachedChain(candidates: Node[], id: string) {
  const ids = new Set(candidates.map(node => node.id));
  return (selections.chains[id] ?? []).filter(hop => ids.has(hop));
}
export const cachedChainGroups = (id: string) =>
  (selections.chainGroups[id] ?? []).map(group => ({ ...group, nodes: [...group.nodes] }));

export function rememberSelection() {
  const id = profileId();
  if (!id) return;
  if (selectedNode()) selections.nodes[id] = selectedNode();
  selections.chains[id] = chain();
  selections.chainGroups[id] = chainGroups();
  savePreferences();
}

/** Creates or updates a saved chain; answers its id. */
export function saveChainGroup(name: string, hops: string[], id?: string) {
  const known = chainGroups().some(group => group.id === id);
  const next = {
    id: known ? id! : `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name,
    nodes: [...hops],
  };
  chainGroups.set(known ? chainGroups().map(group => (group.id === next.id ? next : group)) : [...chainGroups(), next]);
  rememberSelection();
  return next.id;
}

export function deleteChainGroup(id: string) {
  chainGroups.set(chainGroups().filter(group => group.id !== id));
  rememberSelection();
}

export function forgetSelection(id: string) {
  delete selections.nodes[id];
  delete selections.chains[id];
  delete selections.chainGroups[id];
  savePreferences();
}

export function clearProfile() {
  batch(() => {
    profileId.set("");
    rawProfile.set("");
    nodes.set([]);
    selectedNode.set("");
    chain.set([]);
    chainGroups.set([]);
    clearMeasurements();
  });
  watchAutomaticSelection();
}

/** Forgets one node's measurements, after its settings changed. */
export function forgetMeasurement(id: string) {
  const without = <T>(record: Record<string, T>) => {
    const { [id]: _, ...rest } = record;
    return rest;
  };
  batch(() => {
    latencies.set(without(latencies()));
    coldLatencies.set(without(coldLatencies()));
    warmedLatencies.set(without(warmedLatencies()));
    probeStates.set(without(probeStates()));
    probeErrors.set(without(probeErrors()));
  });
}

/** Forgets every measurement: another subscription may reuse the same ids. */
export function clearMeasurements() {
  batch(() => {
    latencies.set({});
    coldLatencies.set({});
    warmedLatencies.set({});
    probeStates.set({});
    probeErrors.set({});
  });
}

const automaticNode = () => {
  const tag = automaticSelection()?.tag;
  return tag ? nodes().find(node => outboundTag(node.id, true) === tag) : undefined;
};

/** What the outbound tags of a config and of the core's connections are called. */
export const connectionNodeNames = (): Record<string, string> =>
  Object.fromEntries([
    ["select", t("connections.selector")],
    ["direct", t("connections.direct")],
    [AUTOMATIC_OUTBOUND_TAG, t("nodes.automatic")],
    ...nodes().map(node => [node.id, node.name]),
  ]);

export function selectedNodeName() {
  if (selectedNode() === AUTOMATIC_NODE_ID) {
    const name = automaticNode()?.name;
    return `${t("nodes.automatic")}${name ? " · " + name : ""}`;
  }
  return nodes().find(node => node.id === selectedNode())?.name || t("nodes.notSelected");
}

export function selectedRegionLabel() {
  const info = selectedNode() === AUTOMATIC_NODE_ID ? automaticNode() : nodes().find(n => n.id === selectedNode());
  const code = info ? regionCode(info.region, info.name) : "";
  return code || (selectedNode() === AUTOMATIC_NODE_ID ? "AUTO" : "··");
}

export function selectedLatencyText() {
  if (!selectedNode()) return "";
  if (selectedNode() === AUTOMATIC_NODE_ID) {
    const delay = automaticSelection()?.delay;
    return connected() && delay ? `${delay} ms` : "";
  }
  const value = latencies()[selectedNode()];
  return value === undefined ? "" : `${value} ms`;
}

export const delayTone = (delay: number): Tone => (delay <= 100 ? "good" : delay <= 300 ? "fair" : "bad");

export function selectedLatencyTone(): Tone {
  if (selectedNode() === AUTOMATIC_NODE_ID) {
    const delay = automaticSelection()?.delay;
    return connected() && delay ? delayTone(delay) : "idle";
  }
  const value = latencies()[selectedNode()];
  return value === undefined ? "idle" : delayTone(value);
}

// The core's url-test group decides behind our back, so ask which node it is using while it matters.
let automaticTimer: ReturnType<typeof setTimeout> | undefined;
let automaticRun = 0;

async function pollAutomaticSelection(run: number) {
  if (run !== automaticRun || phase() !== "CONNECTED" || selectedNode() !== AUTOMATIC_NODE_ID) return;
  try {
    const result = await system.autoSelection();
    if (run !== automaticRun) return;
    batch(() => {
      automaticSelection.set(result);
      if (!result?.delays) return;
      // A batch test's own figures stay, with the cold and warm times that go with them.
      const measured = Object.entries(automaticLatencies(result.delays, nodes(), true)).filter(
        ([id]) => !probeStates()[id]
      );
      latencies.set({ ...latencies(), ...Object.fromEntries(measured) });
    });
  } catch {
    if (run === automaticRun) automaticSelection.set(null);
  }
  if (run === automaticRun) automaticTimer = setTimeout(() => void pollAutomaticSelection(run), 5000);
}

/** Call after the phase, the chosen node or the profile changes. */
export function watchAutomaticSelection() {
  const run = ++automaticRun;
  clearTimeout(automaticTimer);
  automaticSelection.set(null);
  void pollAutomaticSelection(run);
}
