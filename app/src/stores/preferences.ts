// The connection choices kept between runs: what the Tauri shell persists in its WebView storage.
import { batch, setColorScheme, signal, Storage } from "nsh";
import { parsePreferences } from "../../../src/lib/preferences.ts";
import { setLocale } from "../i18n.ts";
import { settings } from "../native.ts";
import type { ConnectionMode } from "../../../src/bridge/generated/bindings.ts";
import type { RouteMode } from "../../../src/lib/profile-config.ts";
import type { ChainGroup } from "../../../src/types/chain.ts";
import { connectionMode } from "./core.ts";

export const routeMode = signal<RouteMode>("rule");
export const chinaGeosite = signal(true);
export const adBlock = signal(false);
export const nodeSort = signal<"default" | "latency">("default");
/** How many nodes are probed at once. */
export const probeConcurrency = signal(16);
export type Theme = "system" | "light" | "dark";
export const theme = signal<Theme>("system");
/** The up and down rates beside the tray icon. */
export const showTraySpeed = signal(false);

/** Per subscription: the chosen node, the applied chain and the saved chain groups. */
export const selections = {
  nodes: {} as Record<string, string>,
  chains: {} as Record<string, string[]>,
  chainGroups: {} as Record<string, ChainGroup[]>,
};

const key = "connection";

export async function restorePreferences() {
  const saved = await Storage.getItem(key);
  if (saved === null) return takeOver();
  let value: any;
  try {
    value = JSON.parse(saved);
  } catch {
    return;
  }
  apply(value);
}

/** The first start takes over what the Tauri shell left in the settings file, under its keys. */
async function takeOver() {
  const stored = await settings.get("preferences");
  const previous = stored ? parsePreferences(JSON.stringify(stored)) : null;
  if (previous) {
    apply(previous);
    setLocale(previous.locale);
  }
  // Empty means turned off on purpose, which is not the same as never chosen.
  const chosen = await settings.get("activeSubscriptionId");
  const active = typeof chosen === "string" ? chosen : previous?.activeProfileId || null;
  if (active !== null) await Storage.setItem("activeSubscriptionId", active);
  // Written even with nothing taken over, so this happens once.
  savePreferences();
}

function apply(value: any) {
  batch(() => {
    if (["rule", "global", "direct"].includes(value.routeMode)) routeMode.set(value.routeMode);
    if (["system", "tun", "manual"].includes(value.connectionMode))
      connectionMode.set(value.connectionMode as ConnectionMode);
    if (typeof value.chinaGeosite === "boolean") chinaGeosite.set(value.chinaGeosite);
    if (typeof value.adBlock === "boolean") adBlock.set(value.adBlock);
    if (value.nodeSort === "latency" || value.nodeSort === "default") nodeSort.set(value.nodeSort);
    if (Number.isInteger(value.probeConcurrency)) probeConcurrency.set(value.probeConcurrency);
    if (value.theme === "light" || value.theme === "dark") theme.set(value.theme);
    if (typeof value.showTraySpeed === "boolean") showTraySpeed.set(value.showTraySpeed);
  });
  if (theme() !== "system") setColorScheme(theme());
  Object.assign(selections.nodes, value.selectedNodes);
  Object.assign(selections.chains, value.chains);
  Object.assign(selections.chainGroups, value.chainGroups);
}

export function savePreferences() {
  void Storage.setItem(
    key,
    JSON.stringify({
      routeMode: routeMode(),
      connectionMode: connectionMode(),
      chinaGeosite: chinaGeosite(),
      adBlock: adBlock(),
      nodeSort: nodeSort(),
      probeConcurrency: probeConcurrency(),
      theme: theme(),
      showTraySpeed: showTraySpeed(),
      selectedNodes: selections.nodes,
      chains: selections.chains,
      chainGroups: selections.chainGroups,
    })
  );
}

export function setTheme(value: Theme) {
  theme.set(value);
  setColorScheme(value);
  savePreferences();
}

export function setShowTraySpeed(value: boolean) {
  showTraySpeed.set(value);
  savePreferences();
}
