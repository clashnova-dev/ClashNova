// `AppState`'s rule sets: the list in storage, the files in the core's directory in the app group.
import { host, platform, signal, Storage } from "nsh";
import { dueRuleSets, parseRuleSets, stageRuleSet, type NewRuleSet, type RuleSet } from "../core/index.ts";
import { AppError } from "../errors.ts";
import { downloadFile, httpsUrl } from "../services/http.ts";
import { vpn } from "../services/vpn.ts";
import { reconnect } from "./tunnel.ts";

export const maxRuleSetBytes = 32 * 1024 * 1024;

export const ruleSets = signal<RuleSet[]>([]);

const key = "ruleSets";

export async function restoreRuleSets() {
  try {
    ruleSets.set(parseRuleSets((await Storage.getItem(key)) ?? ""));
  } catch {
    ruleSets.set([]);
  }
}

async function save(next: RuleSet[]) {
  ruleSets.set(next);
  await Storage.setItem(key, JSON.stringify(next));
  await reconnect();
}

export type RuleSetInput = Omit<NewRuleSet, "root" | "existing">;

/** `AppState.addRuleSet`: the core has to accept the file before it takes a previous one's place. */
export async function addRuleSet(input: RuleSetInput, bytes: Uint8Array) {
  const root = await host.call<string>("app.ruleRoot");
  const { set, config } = stageRuleSet({ ...input, root, existing: JSON.stringify(ruleSets()) }, bytes);
  await host.call("app.ruleWrite", { name: set.fileName, data: toBase64(bytes) });
  const accepted = await vpn.checkConfig(config).then(
    problem => !problem,
    () => false
  );
  if (!accepted) {
    await host.call("app.ruleDiscard", { name: set.fileName }).catch(() => {});
    throw new AppError("settings.rulesApplyFailed");
  }
  const fileName = await host.call<string>("app.ruleCommit", { name: set.fileName });
  await save([...ruleSets().filter(current => current.id !== set.id), { ...set, fileName }]);
}

export async function setRuleSetEnabled(id: string, enabled: boolean) {
  await save(ruleSets().map(set => (set.id === id ? { ...set, enabled } : set)));
}

export async function removeRuleSet(id: string) {
  const current = ruleSets().find(set => set.id === id);
  if (current) await host.call("app.ruleDiscard", { name: current.fileName });
  await save(ruleSets().filter(set => set.id !== id));
}

export async function refreshRuleSet(id: string) {
  const current = ruleSets().find(set => set.id === id);
  if (!current?.remote) return;
  const url = httpsUrl(current.source);
  if (!url) throw new AppError("settings.rulesBadUrl");
  const bytes = await fetchRuleSet(url, current.viaProxy);
  await addRuleSet(
    {
      name: current.name,
      tag: current.tag,
      fileLabel: fileLabel(url),
      source: current.source,
      remote: true,
      intervalHours: current.intervalHours,
      viaProxy: current.viaProxy,
      action: current.action,
      replaceId: current.id,
    },
    bytes
  );
}

/** Run once the core is up, which checks each new file. */
export async function refreshDueRuleSets() {
  for (const id of dueRuleSets(JSON.stringify(ruleSets()))) {
    // A refresh that fails keeps the previous file.
    await refreshRuleSet(id).catch(() => {});
  }
}

/** `AppState._fetch`: past the tunnel unless asked otherwise. Only Android can bind a download to
 * the network outside it; the Flutter app does nothing on iOS either. */
export async function fetchRuleSet(url: URL, viaProxy: boolean): Promise<Uint8Array> {
  const bind = !viaProxy && platform.os === "android";
  if (bind && !(await host.call<boolean>("app.bindDirect", { enable: true }))) {
    throw new AppError("settings.updateFailed", { error: "network" });
  }
  try {
    return await downloadFile(url, maxRuleSetBytes);
  } finally {
    if (bind) await host.call("app.bindDirect", { enable: false }).catch(() => {});
  }
}

/** The last segment of the address, which says what kind of file it is. */
export function fileLabel(url: URL): string {
  if (url.pathname === "" || url.pathname === "/") return "rules.srs";
  return decodeURIComponent(url.pathname.split("/").pop()!);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}
