// The subscriptions of AppState (lib/app_state.dart) and the SubscriptionStore that keeps them: the
// same record in the same Keychain item, so both apps' data has one format.
import { computed, signal } from "nsh";
import {
  canEditTls,
  checkProfile,
  effectiveProfile,
  loadProfile,
  profileNodes,
  validateProfile,
  type LoadedProfile,
  type Outbound,
  type Profile,
  type TlsOptions,
} from "../core/index.ts";
import { AppError, errorText } from "../errors.ts";
import { t } from "../i18n.ts";
import { download, validateUri } from "../services/http.ts";
import { secureRead, secureWrite } from "../services/secureStore.ts";
import { vpn } from "../services/vpn.ts";
import { busy, connected, connecting, coreReady, notice } from "./app.ts";
import { addSkippedNodes } from "./logs.ts";
import { clearProbeResults, testing, tunnelNodesChanged, tunnelSubscription } from "./probe.ts";
import { applySelection, reconnect } from "./tunnel.ts";

const storeKey = "airport.subscription-state.v1";

export interface ExternalSub {
  name: string;
  url: string;
  outbounds: Outbound[];
  profile: Profile | null;
  tlsOverrides: Record<string, TlsOptions>;
  /** Milliseconds since the epoch of the last successful fetch. */
  updatedAt: number | null;
}

export interface ProxyNode {
  id: string;
  name: string;
  /** The protocol, as the node list shows it. */
  detail: string;
  type: string;
  /** Null when the outbound names no server, so it cannot be probed. */
  host: string | null;
  port: number | null;
}

export const externalSubs = signal<ExternalSub[]>([]);
export const activeSubKey = signal<string | null>(null);
/** Empty is automatic selection. */
export const selectedNodeId = signal("");
/** The chain's node ids, entry to exit; active from two hops on. */
export const chain = signal<string[]>([]);
export const refreshingSubs = signal<string[]>([]);
export const refreshErrors = signal<Record<string, string>>({});

export const subKey = (sub: { url: string }) => `ext:${sub.url}`;

export const currentSub = computed(() => {
  const all = externalSubs();
  return all.find(sub => subKey(sub) === activeSubKey()) ?? all[0] ?? null;
});

export const activeNodes = computed<ProxyNode[]>(() =>
  (currentSub()?.outbounds ?? []).map(outbound => {
    const port = Number.parseInt(String(outbound.server_port ?? ""), 10);
    return {
      id: outbound.tag ?? "",
      name: outbound.tag ?? "",
      detail: outbound.type ?? "",
      type: outbound.type ?? "",
      host: outbound.server ? String(outbound.server) : null,
      port: Number.isNaN(port) ? null : port,
    };
  })
);

export const currentNode = computed(() => activeNodes().find(node => node.id === selectedNodeId()) ?? null);

export const chainSummary = computed(() =>
  chain()
    .map(id => activeNodes().find(node => node.id === id)?.name ?? id)
    .join(" → ")
);

// ---- the stored record ----

let storeReady = false;
let writes: Promise<void> = Promise.resolve();

interface Record_ {
  selectedNodeId: string;
  chain: string[];
  activeSubKey: string | null;
  externalSubs: string[];
}

/** `ExternalSub.toJson`. */
function encode(sub: ExternalSub): string {
  return JSON.stringify({
    name: sub.name,
    url: sub.url,
    ...(sub.profile ? {} : { outbounds: sub.outbounds }),
    ...(Object.keys(sub.tlsOverrides).length ? { tlsOverrides: sub.tlsOverrides } : {}),
    ...(sub.profile ? { profile: sub.profile } : {}),
    updatedAt: sub.updatedAt === null ? null : new Date(sub.updatedAt).toISOString(),
  });
}

/** `ExternalSub.fromJson`, with the checks of `SubscriptionStore._validate`. */
function decode(text: string): ExternalSub {
  const json = JSON.parse(text);
  if (
    typeof json?.url !== "string" ||
    typeof json.name !== "string" ||
    (json.outbounds != null && !Array.isArray(json.outbounds))
  ) {
    throw new Error("invalid subscription entry");
  }
  const profile = json.profile && typeof json.profile === "object" ? (json.profile as Profile) : null;
  // Dart writes local times with microseconds; Date reads milliseconds.
  const time = Date.parse(String(json.updatedAt ?? "").replace(/(\.\d{3})\d+/, "$1"));
  return {
    name: json.name,
    url: json.url,
    outbounds: profile ? profileNodes(profile) : (json.outbounds ?? []),
    profile,
    tlsOverrides: json.tlsOverrides ?? {},
    updatedAt: Number.isNaN(time) ? null : time,
  };
}

export async function restoreSubscriptions() {
  try {
    const raw = await secureRead(storeKey);
    if (raw !== null) {
      const record = JSON.parse(raw) as Record_;
      if (
        typeof record.selectedNodeId !== "string" ||
        (record.activeSubKey != null && typeof record.activeSubKey !== "string") ||
        !Array.isArray(record.chain) ||
        !record.chain.every(id => typeof id === "string") ||
        !Array.isArray(record.externalSubs)
      ) {
        throw new Error("invalid subscription store");
      }
      externalSubs.set(record.externalSubs.map(decode));
      activeSubKey.set(record.activeSubKey ?? null);
      selectedNodeId.set(record.selectedNodeId);
      chain.set(record.chain);
    }
    storeReady = true;
  } catch {
    // Unreadable data is kept as it is: nothing is written over it.
    notice.set({ key: "msg.storageFailed" });
  }
}

async function save() {
  try {
    if (!storeReady) throw new AppError("msg.storageFailed");
    const record = JSON.stringify({
      selectedNodeId: selectedNodeId(),
      chain: chain(),
      activeSubKey: activeSubKey(),
      externalSubs: externalSubs().map(encode),
    });
    const next = writes.catch(() => {}).then(() => secureWrite(storeKey, record));
    writes = next;
    await next;
  } catch {
    notice.set({ key: "msg.storageFailed" });
  }
}

/** `_validateSelection`: forget the nodes the current subscription no longer has. */
function selectSubscription(key: string | null) {
  if (activeSubKey() === key) return;
  activeSubKey.set(key);
  clearProbeResults();
}

/** `_nodesUpdated`: results measured on the old nodes no longer apply, and a running tunnel still
 * dials them. */
function nodesUpdated(url: string) {
  const active = currentSub()?.url;
  if (url === active) clearProbeResults();
  const tunnel = tunnelSubscription();
  if (url === (tunnel ?? active) && (connected() || tunnel !== null)) tunnelNodesChanged.set(true);
}

function validateSelection() {
  const ids = new Set(activeNodes().map(node => node.id));
  if (selectedNodeId() && !ids.has(selectedNodeId())) selectedNodeId.set("");
  const pruned = chain().filter(id => ids.has(id));
  if (pruned.length !== chain().length) chain.set(pruned);
}

// ---- actions ----

export async function addSubscription(name: string, url: string) {
  const address = url.trim();
  if (!address) return;
  try {
    validateUri(address);
  } catch (error) {
    notice.set({ text: errorText(error) });
    return;
  }
  const existing = externalSubs().find(sub => sub.url === address);
  const sub: ExternalSub = {
    ...(existing ?? { url: address, outbounds: [], profile: null, tlsOverrides: {}, updatedAt: null }),
    name: name.trim() || address,
  };
  externalSubs.set([...externalSubs().filter(other => other.url !== address), sub]);
  selectSubscription(subKey(sub));
  selectedNodeId.set("");
  await save();
  await refreshSubscription(subKey(sub));
}

/** Profiles libbox has accepted in this run. */
const verified = new WeakSet<Profile>();

/** `_checkSubscription`: once the core is up, the nodes it refuses are left out. */
async function checked(
  loaded: LoadedProfile,
  overrides: Record<string, TlsOptions>,
  stored = false
): Promise<LoadedProfile> {
  addSkippedNodes(loaded.skipped);
  if (!coreReady() || verified.has(loaded.profile)) return loaded;
  const result = await checkProfile(loaded.profile, overrides, stored, vpn.checkConfig);
  addSkippedNodes(result.skipped);
  verified.add(result.profile);
  return result;
}

/** `_resolveProfile`: the profile to connect with, TLS overrides applied. A record without one is
 * fetched again first. */
export async function resolveProfile(sub: ExternalSub): Promise<Profile> {
  const find = () => externalSubs().find(other => other.url === sub.url);
  let current = find();
  if (current && (!current.outbounds.length || !current.profile)) {
    notice.set({ key: "msg.refreshingSub", values: { name: current.name } });
    await refreshSubscription(subKey(current));
    current = find();
  }
  if (!current?.profile) throw new AppError("msg.noNodesInSub");
  if (!verified.has(current.profile)) {
    // A stored profile is checked by this version's libbox before its first use.
    const { profile, nodes } = await checked(
      { profile: current.profile, nodes: current.outbounds, skipped: [] },
      current.tlsOverrides,
      true
    );
    const updated = { ...current, profile, outbounds: nodes };
    externalSubs.set(externalSubs().map(other => (other === current ? updated : other)));
    validateSelection();
    current = updated;
  }
  return effectiveProfile(current.profile!, current.tlsOverrides);
}

async function fetchProvider(url: string, headers: Record<string, string>): Promise<string> {
  const response = await download(url, headers);
  if (response.status !== 200) throw new AppError("msg.downloadFailed", { code: String(response.status) });
  return response.body;
}

export async function refreshSubscription(key: string) {
  const sub = externalSubs().find(other => subKey(other) === key);
  if (!sub || refreshingSubs().includes(key)) return;
  refreshingSubs.set([...refreshingSubs(), key]);
  refreshErrors.set(without(refreshErrors(), key));
  notice.set({ key: "msg.refreshingSub", values: { name: sub.name } });
  try {
    const content = await fetchProvider(sub.url, {});
    const { profile, nodes } = await checked(await loadProfile(content, fetchProvider), sub.tlsOverrides);
    if (!nodes.length) throw new AppError("msg.noNodesInSub");
    // The list may have changed while the download ran.
    const before = externalSubs().find(other => subKey(other) === key);
    if (before && JSON.stringify(before.outbounds) !== JSON.stringify(nodes)) nodesUpdated(before.url);
    externalSubs.set(
      externalSubs().map(other =>
        subKey(other) === key ? { ...other, outbounds: nodes, profile, updatedAt: Date.now() } : other
      )
    );
    validateSelection();
    await save();
    notice.set({ key: "msg.subUpdated", values: { name: sub.name, n: nodes.length } });
  } catch (error) {
    const failure = t("msg.refreshFailed", { error: errorText(error) });
    if (externalSubs().some(other => subKey(other) === key)) {
      refreshErrors.set({ ...refreshErrors(), [key]: failure });
    }
    notice.set({ text: failure });
  } finally {
    refreshingSubs.set(refreshingSubs().filter(other => other !== key));
  }
}

export async function removeSubscription(sub: ExternalSub) {
  refreshErrors.set(without(refreshErrors(), subKey(sub)));
  externalSubs.set(externalSubs().filter(other => other.url !== sub.url));
  if (activeSubKey() === subKey(sub)) selectSubscription(null);
  validateSelection();
  await save();
}

export async function setActiveSub(key: string) {
  selectSubscription(key);
  validateSelection();
  await save();
}

/** `selectNode`: empty is automatic. */
export async function selectNode(id: string) {
  const previous = selectedNodeId();
  selectedNodeId.set(id);
  if (connected()) await applySelection(previous);
  await save();
}

/** `setChain`: node ids from entry to exit. The hops are part of the config, so a running tunnel
 * reconnects. */
export async function setChain(ids: string[]) {
  chain.set([...ids]);
  void save();
  if (connected() || connecting()) await reconnect();
}

/** The nodes of the current subscription whose TLS settings can be edited, and it. */
export const tlsNodes = computed(() => {
  const sub = currentSub();
  return { sub, nodes: (sub?.outbounds ?? []).filter(canEditTls) };
});

/** `saveNodeTls`. Returns what went wrong, or null. */
export async function saveNodeTls(sub: ExternalSub, tag: string, options: TlsOptions): Promise<string | null> {
  const refused = () =>
    busy() ||
    testing() ||
    currentSub() !== sub ||
    refreshingSubs().includes(subKey(sub)) ||
    !sub.outbounds.some(outbound => outbound.tag === tag && canEditTls(outbound));
  if (refused()) return t("msg.requestFailed");
  busy.set(true);
  try {
    const overrides = { ...sub.tlsOverrides, [tag]: options };
    if (Object.keys(options).length === 0) delete overrides[tag];
    // Throws for a combination the kernel cannot run.
    const effective = effectiveProfile(sub.profile ?? { outbounds: sub.outbounds }, overrides);
    if (coreReady()) await validateProfile(effective, vpn.checkConfig);
    if (currentSub() !== sub) return t("msg.requestFailed");
    const updated = { ...sub, tlsOverrides: overrides };
    externalSubs.set(externalSubs().map(other => (other === sub ? updated : other)));
    await save();
    if (JSON.stringify(sub.tlsOverrides[tag]) !== JSON.stringify(overrides[tag])) nodesUpdated(sub.url);
    return null;
  } catch (error) {
    return errorText(error);
  } finally {
    busy.set(false);
  }
}

function without(map: Record<string, string>, key: string) {
  const { [key]: _, ...rest } = map;
  return rest;
}

/** `buildSyncPayload`: the subscriptions and the selection, for another device to take. */
export function buildSyncPayload(): string {
  const active = externalSubs().find(sub => subKey(sub) === activeSubKey());
  return JSON.stringify({
    v: 1,
    subs: externalSubs().map(sub => ({
      name: sub.name,
      url: sub.url,
      content: JSON.stringify(sub.profile ?? { outbounds: sub.outbounds }),
    })),
    sel: {
      activeUrl: active?.url ?? null,
      activeName: active?.name ?? null,
      node: selectedNodeId() || null,
      chain: chain(),
    },
  });
}

interface SyncPayload {
  v?: unknown;
  subs?: unknown;
  sel?: { activeUrl?: unknown; activeName?: unknown; node?: unknown; chain?: unknown };
}

/** `applySyncedConfig`: merges the other device's subscriptions by address, without downloading
 * them again, then takes its selection. Returns how many were merged. */
export async function applySyncedConfig(payload: string): Promise<number> {
  const data = JSON.parse(payload) as SyncPayload;
  if (data?.v !== 1 || !Array.isArray(data.subs)) throw new AppError("lan.syncFailed");
  const byUrl = new Map(externalSubs().map(sub => [sub.url, sub]));
  let count = 0;
  for (const entry of data.subs as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object") continue;
    const url = typeof entry.url === "string" ? entry.url : "";
    const content = typeof entry.content === "string" ? entry.content : "";
    if (!content) continue;
    const name = (typeof entry.name === "string" && entry.name.trim()) || url || "sub";
    const before = byUrl.get(url);
    let parsed: LoadedProfile;
    try {
      // The content is a whole profile: it names nothing to download.
      parsed = await checked(
        await loadProfile(content, () => Promise.reject(new AppError("lan.syncFailed"))),
        before?.tlsOverrides ?? {}
      );
    } catch {
      continue;
    }
    refreshErrors.set(without(refreshErrors(), `ext:${url}`));
    if (JSON.stringify(before?.outbounds) !== JSON.stringify(parsed.nodes)) nodesUpdated(url);
    byUrl.set(url, {
      name,
      url,
      outbounds: parsed.nodes,
      profile: parsed.profile,
      tlsOverrides: before?.tlsOverrides ?? {},
      updatedAt: Date.now(),
    });
    count++;
  }
  externalSubs.set([...byUrl.values()]);

  const selection = data.sel ?? {};
  const active =
    externalSubs().find(sub => sub.url !== "" && sub.url === selection.activeUrl) ??
    externalSubs().find(sub => sub.name !== "" && sub.name === selection.activeName);
  if (active) {
    selectSubscription(subKey(active));
    // A node's id is its outbound's tag; one the subscription does not have is left out.
    const tags = new Set(active.outbounds.map(outbound => String(outbound.tag ?? "")));
    const node = selection.node;
    selectedNodeId.set(typeof node === "string" && tags.has(node) ? node : "");
    const hops = Array.isArray(selection.chain) ? selection.chain : [];
    chain.set(hops.filter((id): id is string => typeof id === "string" && tags.has(id)));
  }
  validateSelection();
  await save();
  return count;
}
