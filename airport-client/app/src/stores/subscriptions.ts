// The subscription list and putting one into use (src/stores/subscriptions.ts of the Tauri shell).
import { batch, signal, Storage } from "nsh";
import { msg } from "../../../src/i18n/index.ts";
import { AUTOMATIC_NODE_ID, preferredNode } from "../../../src/lib/automatic-selection.ts";
import { providerRefreshInterval } from "../../../src/lib/clash-providers.ts";
import { parseDeepLink } from "../../../src/lib/deep-link.ts";
import { canEditTls, effectiveProfile, type TlsOptions } from "../../../src/lib/node-tls.ts";
import { parseSingBoxProfile } from "../../../src/lib/profiles.ts";
import { parseSubscriptionUsage, type SubscriptionDownload } from "../../../src/lib/subscription-info.ts";
import { prepareSubscription, skippedLabels } from "../../../src/lib/subscription-nodes.ts";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { t } from "../i18n.ts";
import { core, subscriptions as native } from "../native.ts";
import { normalizeContent } from "../services/normalize-content.ts";
import { addActivity } from "./activity.ts";
import { confirm } from "./confirmation.ts";
import { applySnapshot, profileConfig, setMessage } from "./connection.ts";
import { busy, connected, connectionMode } from "./core.ts";
import {
  cachedChain,
  cachedChainGroups,
  cachedNode,
  chain,
  chainGroups,
  clearMeasurements,
  clearProfile,
  forgetMeasurement,
  forgetSelection,
  nodes,
  profileId,
  profileKind,
  rawProfile,
  rememberSelection,
  selectedNode,
  watchAutomaticSelection,
} from "./nodes.ts";
import { notify } from "./notice.ts";
import { cancelProbes, probeSummary, testing } from "./probe.ts";

export { busy };

export type Draft = {
  name: string;
  url: string;
  file: { name: string; text(): Promise<string> } | null;
  autoUpdateHours: number;
};

export const profiles = signal<ExternalProfile[]>([]);
export const activeId = signal("");
export const activeProfile = () => profiles().find(item => item.id === activeId());

const activeKey = "activeSubscriptionId";
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isProfile = (item: any): item is ExternalProfile =>
  typeof item?.id === "string" &&
  typeof item?.name === "string" &&
  typeof item?.url === "string" &&
  typeof item?.raw === "string" &&
  typeof item?.updatedAt === "string";

async function save(list: ExternalProfile[]) {
  // A download or an edit can change a node's TLS version or fingerprint, so what is kept of the
  // local TLS settings is laid over it and checked before the copy on disk is replaced.
  const previous = new Map(profiles().map(item => [item.id, item.raw]));
  for (const item of list) {
    if (!item.tlsOverrides || item.raw === previous.get(item.id)) continue;
    const effective = effectiveProfile(item.raw, item.tlsOverrides);
    if (effective !== item.raw) await native.validate(effective);
  }
  await native.save(JSON.stringify(list));
  profiles.set(list);
  scheduleUpdates();
  scheduleProviders();
}

async function remember(id: string) {
  await Storage.setItem(activeKey, id);
  activeId.set(id);
  scheduleProviders();
}

let lastValidated = "";

/** Loads a subscription into the core. A running connection is dropped for it, and started again
 * on the new one where `resume` says so. */
async function activate(profile: ExternalProfile, resume = false) {
  let runtime = profile.raw;
  // An older cache may hold nodes this core does not support. Checked before the connection is
  // dropped, and the saved file is left as it was.
  if (runtime !== lastValidated) {
    const skipped = new Map<string, string>();
    const cleaned = await prepareSubscription(JSON.parse(runtime), skipped, text => native.validate(text));
    if (skipped.size) {
      reportSkipped(skippedLabels(skipped));
      runtime = cleaned;
    }
    lastValidated = runtime;
  }
  const effective = effectiveProfile(runtime, profile.tlsOverrides);
  const parsed = parseSingBoxProfile(effective);
  const wasConnected = connected();
  const mode = connectionMode();
  if (wasConnected) applySnapshot(await core.connection.disconnect());
  batch(() => {
    profileId.set(profile.id);
    rawProfile.set(effective);
    nodes.set(parsed.nodes);
    selectedNode.set(preferredNode(parsed.config, cachedNode(parsed.nodes, profile.id), parsed.nodes));
    chain.set(cachedChain(parsed.nodes, profile.id));
    chainGroups.set(cachedChainGroups(profile.id));
    clearMeasurements();
    probeSummary.set("");
  });
  cancelProbes();
  await core.profile.save(profileConfig());
  // Remembered only once the config is on disk.
  await remember(profile.id);
  if (resume && wasConnected) applySnapshot(await core.connection.connect(mode));
  rememberSelection();
  watchAutomaticSelection();
  setMessage(msg("subscriptions.nowUsing", { name: profile.name }));
  addActivity(msg("log.subscriptionSwitched", { name: profile.name }));
}

/** One operation at a time, so a slow download cannot overwrite what happened meanwhile. */
async function exclusively<T>(work: () => Promise<T>): Promise<T | undefined> {
  if (busy()) return;
  busy.set(true);
  try {
    return await work();
  } finally {
    busy.set(false);
  }
}

export async function loadProfiles() {
  await exclusively(async () => {
    try {
      const data: unknown = JSON.parse(await native.load());
      if (data !== null && !Array.isArray(data)) throw "native.subscriptionListInvalid";
      const list = (data ?? []) as unknown[];
      const valid = list.filter(isProfile);
      if (valid.length !== list.length) await native.save(JSON.stringify(valid));
      const saved = await Storage.getItem(activeKey);
      profiles.set(valid);
      scheduleUpdates();
      // Never chosen yet: the first one, as the Tauri shell does. An emptied choice stays empty.
      const active = saved === null ? valid[0] : valid.find(item => item.id === saved);
      if (!active) return;
      activeId.set(active.id);
      scheduleProviders();
      try {
        await activate(active);
        setMessage("subscriptions.restored");
      } catch (error) {
        notify(msg("error.restoreFailed", { error: reason(error) }), "error");
      }
    } catch (error) {
      notify(msg("error.subscriptionListFailed", { error: reason(error) }), "error");
    }
  });
}

/** Skipped nodes are reported once the import is kept: all of them in the activity log, and the
 * first few in a notice unless the update ran on its own. */
function reportSkipped(skipped: string[], announce = true) {
  for (let i = 0; i < skipped.length; i += 12) {
    const some = skipped.slice(i, i + 12);
    addActivity(msg("subscriptions.skippedNodes", { count: some.length, names: some.join("、") }), "WARN");
  }
  if (!announce || !skipped.length) return;
  const names = skipped.slice(0, 3).join("、") + (skipped.length > 3 ? "…" : "");
  notify(msg("subscriptions.skippedNodes", { count: skipped.length, names }));
}

/** Imports and starts using a subscription. Throws a message key or the backend's text; false
 * means nothing was added. */
export async function addProfile(draft: Draft, { confirmed = false } = {}): Promise<boolean> {
  const added = await exclusively(async () => {
    let name = draft.name.trim();
    let url = draft.url.trim();
    // A pasted one-click import link yields only its subscription address.
    if (!draft.file && /^(clash|clashmeta):/i.test(url)) {
      const link = parseDeepLink(url);
      if (link?.kind !== "importUrl") throw "deepLink.rejected";
      url = link.url;
      name ||= link.name || t("deepLink.importedName");
    }
    if (!name || (!url && !draft.file)) throw "subscriptions.formIncomplete";
    if (
      !confirmed &&
      connected() &&
      !(await confirm({
        title: "confirmation.switchTitle",
        body: msg("confirmation.switchBody", { name }),
        confirmLabel: "app.importUse",
      }))
    )
      return false;
    const downloaded: SubscriptionDownload = draft.file
      ? { raw: await draft.file.text(), userinfo: null }
      : await native.fetch(url);
    const { config, skipped } = await normalizeContent(downloaded.raw, native);
    const profile: ExternalProfile = {
      id: crypto.randomUUID(),
      name,
      url: draft.file ? "" : url,
      raw: config,
      sourceRaw: downloaded.raw,
      providerAutoUpdate: true,
      autoUpdateHours: draft.file ? 0 : draft.autoUpdateHours,
      updatedAt: new Date().toISOString(),
      usage: parseSubscriptionUsage(downloaded.userinfo),
    };
    await save([...profiles(), profile]);
    await activate(profile);
    reportSkipped(skipped);
    return true;
  });
  return added === true;
}

export async function selectProfile(profile: ExternalProfile) {
  await exclusively(async () => {
    try {
      if (
        connected() &&
        !(await confirm({
          title: "confirmation.switchTitle",
          body: msg("confirmation.switchBody", { name: profile.name }),
          confirmLabel: "subscriptions.useSubscription",
        }))
      )
        return;
      await activate(profile);
    } catch (error) {
      notify(msg("error.subscriptionSwitchFailed", { error: reason(error) }), "error");
    }
  });
}

/** Downloads a subscription again, or re-reads its file, into a new copy of the profile. */
async function renew(profile: ExternalProfile, force: boolean) {
  const downloaded: SubscriptionDownload = profile.url
    ? await native.fetch(profile.url)
    : { raw: profile.sourceRaw!, userinfo: null };
  const { config, skipped } = await normalizeContent(downloaded.raw, native, force);
  const updated: ExternalProfile = {
    ...profile,
    raw: config,
    sourceRaw: downloaded.raw,
    providerAutoUpdate: true,
    usage: profile.url ? parseSubscriptionUsage(downloaded.userinfo) : profile.usage,
    updatedAt: new Date().toISOString(),
  };
  return { updated, skipped };
}

const replaced = (updated: ExternalProfile) => profiles().map(item => (item.id === updated.id ? updated : item));

/** Keeps one node's TLS overrides with the subscription. The running tunnel is left alone; tests
 * and the next connect read the new config. */
export async function saveNodeTls(id: string, tag: string, options: TlsOptions) {
  const profile = profiles().find(item => item.id === activeId());
  if (!profile || profile.id !== id) throw new Error("error.subscriptionGone");
  if (busy() || testing()) throw new Error("native.connectionBusy");
  if (!JSON.parse(profile.raw).outbounds.some((node: any) => node.tag === tag && canEditTls(node)))
    throw new Error("error.subscriptionGone");
  busy.set(true);
  try {
    const tlsOverrides = { ...profile.tlsOverrides, [tag]: options };
    if (!Object.values(options).some(Boolean)) delete tlsOverrides[tag];
    const effective = effectiveProfile(profile.raw, tlsOverrides);
    await native.validate(effective);
    if (profiles().find(item => item.id === id) !== profile) throw new Error("error.subscriptionGone");
    await save(profiles().map(item => (item.id === id ? { ...item, tlsOverrides } : item)));
    rawProfile.set(effective);
    forgetMeasurement(tag);
  } finally {
    busy.set(false);
  }
}

/** Replaces the subscription's own route.rules and nothing else, and has the core take them at once
 * if it is the one in use. The profile stops updating on its own, or the next download would undo
 * the edit. */
export async function saveExternalRules(id: string, rules: unknown[]) {
  if (busy()) throw new Error("native.connectionBusy");
  const profile = profiles().find(item => item.id === id);
  if (!profile) throw new Error("error.subscriptionGone");
  busy.set(true);
  try {
    const config = JSON.parse(profile.raw);
    config.route = config.route && typeof config.route === "object" ? config.route : {};
    config.route.rules = rules;
    const { config: raw, skipped } = await normalizeContent(JSON.stringify(config), native, true);
    const updated = { ...profile, raw, providerAutoUpdate: false, updatedAt: new Date().toISOString() };
    await save(replaced(updated));
    reportSkipped(skipped);
    if (activeId() === id) await activate(updated, true);
  } finally {
    busy.set(false);
  }
}

/** What the editing dialogs ask for before they change a profile; they show what is thrown. */
function editable(id: string): ExternalProfile {
  if (busy()) throw new Error("native.connectionBusy");
  const profile = profiles().find(item => item.id === id);
  if (!profile) throw new Error("error.subscriptionGone");
  return profile;
}

/** Keeps the text as edited, whitespace and comments included, beside the config made from it. */
export async function saveExternalEdit(id: string, edited: string) {
  const profile = editable(id);
  busy.set(true);
  try {
    const { config: raw, skipped } = await normalizeContent(edited, native);
    const updated: ExternalProfile = {
      ...profile,
      sourceRaw: edited,
      providerAutoUpdate: true,
      raw,
      updatedAt: new Date().toISOString(),
    };
    await save(replaced(updated));
    reportSkipped(skipped);
    if (activeId() === id) await activate(updated, true);
  } finally {
    busy.set(false);
  }
}

/** Renames a subscription, moves it to another address and sets how often it updates. Only a new
 * address is downloaded again; the rest is bookkeeping. */
export async function saveExternalInfo(id: string, name: string, url: string, autoUpdateHours: number) {
  const profile = editable(id);
  const nextName = name.trim();
  const nextUrl = url.trim();
  if (!nextName) throw new Error("subscriptions.formIncomplete");
  busy.set(true);
  try {
    let { raw, usage, updatedAt, sourceRaw } = profile;
    let skipped: string[] = [];
    const moved = nextUrl !== profile.url;
    if (nextUrl && moved) {
      const downloaded = await native.fetch(nextUrl);
      ({ config: raw, skipped } = await normalizeContent(downloaded.raw, native));
      sourceRaw = downloaded.raw;
      usage = parseSubscriptionUsage(downloaded.userinfo);
      updatedAt = new Date().toISOString();
    }
    const updated: ExternalProfile = {
      ...profile,
      name: nextName,
      url: nextUrl,
      tlsOverrides: moved ? undefined : profile.tlsOverrides,
      raw,
      sourceRaw,
      providerAutoUpdate: moved ? true : profile.providerAutoUpdate,
      autoUpdateHours:
        Number.isFinite(autoUpdateHours) && autoUpdateHours >= 0 ? autoUpdateHours : profile.autoUpdateHours,
      usage,
      updatedAt,
    };
    await save(replaced(updated));
    reportSkipped(skipped);
    // The core holds the config with the TLS settings in it, which a new address drops.
    if (activeId() === id && (raw !== profile.raw || (moved && profile.tlsOverrides))) await activate(updated, true);
  } finally {
    busy.set(false);
  }
}

/** Keeps the nodes tagged `kept` and adds those `add` holds, as links or Base64. */
export async function saveExternalNodes(id: string, kept: string[], add: string) {
  const profile = editable(id);
  busy.set(true);
  try {
    const isNode = (o: any) =>
      o && typeof o === "object" && typeof o.server === "string" && o.server && Number.isInteger(o.server_port);
    let added: unknown[] = [];
    let skipped: string[] = [];
    if (add.trim()) {
      const converted = await normalizeContent(add.trim(), native);
      skipped = converted.skipped;
      const config = JSON.parse(converted.config);
      added = Array.isArray(config?.outbounds) ? config.outbounds.filter(isNode) : [];
      if (!added.length) throw new Error("error.noNodesAdded");
    }
    const config = JSON.parse(profile.raw);
    const outbounds: any[] = Array.isArray(config.outbounds) ? config.outbounds : [];
    config.outbounds = [
      ...outbounds.filter(o => isNode(o) && kept.includes(o.tag)),
      ...added,
      ...outbounds.filter(o => !isNode(o)),
    ];
    const whole = await normalizeContent(JSON.stringify(config), native);
    const updated: ExternalProfile = {
      ...profile,
      raw: whole.config,
      providerAutoUpdate: false,
      updatedAt: new Date().toISOString(),
    };
    await save(replaced(updated));
    reportSkipped([...skipped, ...whole.skipped]);
    if (activeId() === id) await activate(updated, true);
  } finally {
    busy.set(false);
  }
}

export async function refreshProfile(profile: ExternalProfile) {
  if (!profile.url && !profile.sourceRaw) return;
  await exclusively(async () => {
    try {
      if (
        connected() &&
        activeId() === profile.id &&
        !(await confirm({
          title: "confirmation.refreshTitle",
          body: "confirmation.refreshBody",
          confirmLabel: "subscriptions.updateSubscription",
        }))
      )
        return;
      const { updated, skipped } = await renew(profile, true);
      await save(replaced(updated));
      reportSkipped(skipped);
      if (activeId() === updated.id) await activate(updated, true);
      setMessage(msg("subscriptions.updatedNamed", { name: profile.name }));
    } catch (error) {
      notify(reason(error), "error");
    }
  });
}

// The providers a subscription points at are checked on their own period, as in the Vue store. Only
// a change of content reloads the core.
let providerTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleProviders() {
  clearTimeout(providerTimer);
  const profile = activeProfile();
  const source = profile?.providerAutoUpdate === false ? undefined : profile?.sourceRaw;
  const delay = source ? providerRefreshInterval(source) : 0;
  if (delay) providerTimer = setTimeout(refreshProviders, Math.max(1000, delay));
}

async function refreshProviders() {
  const profile = activeProfile();
  if (!profile?.sourceRaw || profile.providerAutoUpdate === false || busy() || profileKind() !== "external")
    return scheduleProviders();
  try {
    // Downloaded without holding `busy`, so a slow server does not freeze the buttons.
    const { config: raw, skipped } = await normalizeContent(profile.sourceRaw, native, false);
    reportSkipped(skipped, false);
    // Switched, removed or edited while it downloaded: this result is stale.
    if (activeProfile() !== profile || raw === profile.raw) return;
    await exclusively(async () => {
      const updated = { ...profile, raw, updatedAt: new Date().toISOString() };
      await save(replaced(updated));
      await activate(updated, true);
    });
  } catch (error) {
    addActivity(reason(error), "WARN");
  } finally {
    scheduleProviders();
  }
}

// Scheduled updates, as in the Vue store: each address on its own period (`autoUpdateHours`; 0 or
// absent is off). Hand-edited profiles (`providerAutoUpdate === false`) wait for a manual refresh,
// since downloading again would drop the edits.
let updateTimer: ReturnType<typeof setTimeout> | undefined;
let updating = false;

const period = (profile: ExternalProfile) =>
  Number.isFinite(profile.autoUpdateHours) && profile.autoUpdateHours! > 0 ? profile.autoUpdateHours! * 3_600_000 : 0;
const scheduled = (profile: ExternalProfile) =>
  Boolean(profile.url) && profile.providerAutoUpdate !== false && period(profile) > 0;
function dueAt(profile: ExternalProfile) {
  const at = Date.parse(profile.updatedAt ?? "");
  return Number.isFinite(at) ? at + period(profile) : 0;
}

function scheduleUpdates() {
  clearTimeout(updateTimer);
  const next = Math.min(...profiles().filter(scheduled).map(dueAt));
  if (!Number.isFinite(next)) return;
  // At least a minute out: what is overdue at startup waits, and a failed round does not spin.
  updateTimer = setTimeout(updateDue, Math.max(60_000, next - Date.now()));
}

async function updateDue() {
  if (updating) return;
  updating = true;
  try {
    for (const profile of profiles().filter(item => scheduled(item) && dueAt(item) <= Date.now())) {
      try {
        // Downloaded without holding `busy`, so a slow server does not freeze the buttons.
        const { updated, skipped } = await renew(profile, false);
        await exclusively(async () => {
          // Removed or refreshed while it downloaded: this result is stale.
          const current = profiles().find(item => item.id === profile.id);
          if (current?.updatedAt !== profile.updatedAt) return;
          await save(replaced(updated));
          reportSkipped(skipped, false);
          if (updated.raw !== current.raw && activeId() === updated.id) await activate(updated, true);
          addActivity(msg("log.subscriptionAutoUpdated", { name: updated.name }));
        });
      } catch (error) {
        addActivity(msg("log.subscriptionAutoUpdateFailed", { name: profile.name, error: reason(error) }), "WARN");
      }
    }
  } finally {
    updating = false;
    scheduleUpdates();
  }
}

export async function removeProfile(profile: ExternalProfile) {
  await exclusively(async () => {
    const approved = await confirm({
      title: "confirmation.removeTitle",
      body: msg("confirmation.removeBody", { name: profile.name }),
      confirmLabel: "subscriptions.removeSubscription",
      danger: true,
      details: activeId() === profile.id ? ["confirmation.activeSubscription"] : [],
    });
    if (!approved) return;
    try {
      if (activeId() === profile.id) {
        if (connected()) applySnapshot(await core.connection.disconnect());
        await core.profile.clear();
        cancelProbes();
        clearProfile();
        await remember("");
      }
      await save(profiles().filter(item => item.id !== profile.id));
      forgetSelection(profile.id);
    } catch (error) {
      notify(msg("error.subscriptionRemoveFailed", { error: reason(error) }), "error");
    }
  });
}

// Sync between devices on the LAN, in the payload the other shells read and write.
export function buildLanSyncPayload(): string {
  const active = activeProfile();
  return JSON.stringify({
    v: 1,
    subs: profiles().map(item => ({ name: item.name, url: item.url, content: item.raw })),
    sel: {
      activeUrl: active?.url || null,
      activeName: active?.name || null,
      node: selectedNode() || null,
      chain: [...chain()],
    },
  });
}

/** Merges a received payload, by address (by name where there is none), and follows the sender's
 * choice where it can. Answers how many subscriptions came across. */
export async function applyLanSyncPayload(payload: string): Promise<number> {
  const data = JSON.parse(payload);
  if (!data || data.v !== 1 || !Array.isArray(data.subs)) throw new Error("lan.syncBadPayload");
  if (busy()) throw new Error("native.connectionBusy");
  return (await exclusively(() => mergeSynced(data)))!;
}

async function mergeSynced(data: any): Promise<number> {
  const keyOf = (item: { url?: string; name?: string }) => (item.url ? `u:${item.url}` : `n:${item.name ?? ""}`);
  const byKey = new Map(profiles().map(item => [keyOf(item), { ...item }]));
  let count = 0;
  for (const sub of data.subs) {
    if (!sub || typeof sub.content !== "string" || !sub.content) continue;
    let raw: string;
    try {
      const { config, skipped } = await normalizeContent(sub.content, native);
      reportSkipped(skipped);
      raw = config;
    } catch {
      continue; // One that cannot be read or converted is left out.
    }
    const received = { raw, sourceRaw: sub.content, updatedAt: new Date().toISOString() };
    const existing = byKey.get(keyOf(sub));
    if (existing) Object.assign(existing, { name: sub.name || existing.name, ...received });
    else
      byKey.set(keyOf(sub), {
        id: crypto.randomUUID(),
        name: sub.name || sub.url || "sub",
        url: sub.url || "",
        ...received,
      });
    count++;
  }
  const merged = [...byKey.values()];
  await save(merged);

  const choice = data.sel ?? {};
  const active =
    (choice.activeUrl && merged.find(item => item.url === choice.activeUrl)) ||
    (choice.activeName && merged.find(item => item.name === choice.activeName));
  if (!active) return count;
  // Putting it into use drops a running connection; it is brought back once the choice is applied.
  const wasConnected = connected();
  const mode = connectionMode();
  await activate(active);
  try {
    const ids = new Set(nodes().map(node => node.id));
    batch(() => {
      if (choice.node && (ids.has(choice.node) || choice.node === AUTOMATIC_NODE_ID)) selectedNode.set(choice.node);
      if (Array.isArray(choice.chain))
        chain.set(choice.chain.filter((id: unknown) => typeof id === "string" && ids.has(id)));
    });
    await core.profile.save(profileConfig());
    rememberSelection();
    watchAutomaticSelection();
  } catch {
    // The subscriptions are in; only the sender's choice was not applied.
  }
  if (wasConnected) applySnapshot(await core.connection.connect(mode));
  return count;
}
