// What the settings page edits beyond the appearance: the network settings draft, launch at login,
// the system proxy check and the log folder (src/stores/settings.ts of the Tauri shell).
import { batch, computed, linkedSignal, signal, Storage } from "nsh";
import { Application } from "nsh/desktop";
import type { MessageKey, Text } from "../../../src/i18n/index.ts";
import {
  REPAIR_KEYS,
  type RepairKey,
  type RepairProgress,
  type RepairReport,
} from "../../../src/lib/network-repair.ts";
import {
  DEFAULT_PROXY_PORT,
  defaultTunSettings,
  parseRouteExclude,
  proxyAddress,
  validateProxyPort,
  validateTunMtu,
  type NetworkSettings,
  type TunSettings,
} from "../../../src/lib/network-settings.ts";
import { t } from "../i18n.ts";
import { core, settings, system } from "../native.ts";
import { confirm } from "./confirmation.ts";
import { applySnapshot, profileConfig, reconcileConnectionError } from "./connection.ts";
import { busy, connected, connectionMode, networkSettings, phase } from "./core.ts";
import { refreshLogs } from "./logs.ts";
import { rawProfile } from "./nodes.ts";
import { notify } from "./notice.ts";
import { tunBusy } from "./tun.ts";

// The preference key the Tauri shell keeps a copy under (src/lib/settings-store.ts).
const storeKey = "networkSettings";
const saved = () => networkSettings();
const tunOf = (value: NetworkSettings | null): TunSettings => ({ ...defaultTunSettings(), ...value?.tun });

// The drafts follow what the core holds until they are edited, and again after each save.
export const draftAllowLan = linkedSignal(() => saved()?.allowLan ?? false);
export const draftProxyPort = linkedSignal(() => String(saved()?.proxyPort ?? DEFAULT_PROXY_PORT));
export const draftTun = linkedSignal(() => tunOf(saved()));
export const draftTunMtu = linkedSignal(() => String(tunOf(saved()).mtu));
export const draftTunExclude = linkedSignal(() => tunOf(saved()).routeExclude.join("\n"));
export const setTun = <K extends keyof TunSettings>(key: K, value: TunSettings[K]) =>
  draftTun.set({ ...draftTun(), [key]: value });

export const networkLoaded = () => saved() !== null;
export const localProxyAddress = () => proxyAddress(saved()?.proxyPort ?? DEFAULT_PROXY_PORT);

export const networkDirty = computed(() => {
  const current = saved();
  if (!current) return false;
  const tun = tunOf(current);
  const draft = draftTun();
  return (
    draftAllowLan() !== current.allowLan ||
    draftProxyPort().trim() !== String(current.proxyPort) ||
    draftTunMtu().trim() !== String(tun.mtu) ||
    draftTunExclude().trim() !== tun.routeExclude.join("\n") ||
    (
      ["stack", "strictRoute", "ipv6", "autoRedirect", "killSwitch", "dnsMode", "dnsRemote", "dnsDomestic"] as const
    ).some(key => draft[key] !== tun[key])
  );
});

export const networkError = signal<Text>("");
const saving = signal(false);

export async function saveNetworkSettings() {
  const current = saved();
  if (!current || busy() || connected() || saving()) return;
  networkError.set("");
  let next: NetworkSettings;
  try {
    next = {
      proxyPort: validateProxyPort(draftProxyPort()),
      allowLan: draftAllowLan(),
      tun: { ...draftTun(), mtu: validateTunMtu(draftTunMtu()), routeExclude: parseRouteExclude(draftTunExclude()) },
    };
  } catch (error) {
    networkError.set(error instanceof Error ? error.message : String(error));
    return;
  }
  const tun = tunOf(current);
  const details: Text[] = [`${t("settings.proxyPort")}: ${next.proxyPort}`];
  if (next.allowLan && !current.allowLan) details.push("confirmation.lanWarning");
  if (tun.killSwitch && !next.tun.killSwitch) details.push("confirmation.guardWarning");
  if (!next.tun.strictRoute || next.tun.routeExclude.some(prefix => !tun.routeExclude.includes(prefix)))
    details.push("confirmation.routeWarning");
  const approved = await confirm({
    title: "confirmation.networkTitle",
    body: "confirmation.networkBody",
    confirmLabel: "settings.saveNetworkSettings",
    details,
  });
  if (!approved || busy() || connected()) return;
  saving.set(true);
  busy.set(true);
  try {
    const kept = await core.network.saveSettings(next);
    await settings.set(storeKey, kept);
    networkSettings.set(kept);
    notify("settings.networkSaved");
  } catch (error) {
    networkError.set(error instanceof Error ? error.message : String(error));
  } finally {
    batch(() => {
      busy.set(false);
      saving.set(false);
    });
  }
}

export const proxyDiagnostic = signal<Text>("settings.checkingSystemProxy");
export const diagnosticBusy = signal(false);

export async function refreshProxyDiagnostics() {
  if (diagnosticBusy()) return;
  diagnosticBusy.set(true);
  try {
    proxyDiagnostic.set((await core.network.proxyDiagnostics()) as MessageKey);
  } catch (error) {
    proxyDiagnostic.set(String(error));
  } finally {
    diagnosticBusy.set(false);
  }
}

export const autostartEnabled = signal(false);
export const autostartReady = signal(false);
export const autostartBusy = signal(false);
export const autostartError = signal<Text>("");

/** The Tauri shell registered its own way: what was on is turned on again in this one, once. */
async function takeOverAutostart() {
  if (await Storage.getItem("autostartTakenOver")) return;
  if (await system.removeLegacyAutostart()) await Application.setLaunchAtLogin(true);
  await Storage.setItem("autostartTakenOver", "1");
}

export async function loadAutostart() {
  try {
    await takeOverAutostart();
  } catch (error) {
    autostartError.set(String(error));
  }
  try {
    const enabled = await Application.launchAtLogin();
    batch(() => {
      autostartEnabled.set(enabled);
      autostartReady.set(true);
    });
  } catch (error) {
    autostartError.set(String(error));
  }
}

export async function toggleAutostart() {
  if (!autostartReady() || autostartBusy()) return;
  autostartBusy.set(true);
  autostartError.set("");
  try {
    const approved = await confirm({
      title: "confirmation.startupTitle",
      body: autostartEnabled() ? "confirmation.startupDisable" : "confirmation.startupEnable",
      confirmLabel: "confirmation.continue",
    });
    if (!approved) return;
    await Application.setLaunchAtLogin(!autostartEnabled());
    autostartEnabled.set(await Application.launchAtLogin());
  } catch (error) {
    autostartError.set(String(error));
  } finally {
    autostartBusy.set(false);
  }
}

export const logPath = signal("");
export const loadLogPath = () =>
  system
    .logDirectory()
    .then(path => logPath.set(path))
    .catch(() => {});
export const openLogs = () => void system.openLogDirectory().catch(error => notify(String(error), "error"));

/** The kill switch and IPv6 of the TUN settings, from the security page; not while connected. */
export async function setTunProtection(patch: Partial<Pick<TunSettings, "killSwitch" | "ipv6">>) {
  const current = saved();
  if (busy() || connected() || !current || connectionMode() !== "tun") return;
  busy.set(true);
  networkError.set("");
  try {
    const approved = await confirm({
      title: "confirmation.networkTitle",
      body: "confirmation.networkBody",
      confirmLabel: "confirmation.continue",
      details: patch.killSwitch === false ? ["confirmation.guardWarning"] : [],
    });
    if (!approved) return;
    const kept = await core.network.saveSettings({ ...current, tun: { ...tunOf(current), ...patch } });
    await settings.set(storeKey, kept);
    networkSettings.set(kept);
  } catch (error) {
    networkError.set(error instanceof Error ? error.message : String(error));
  } finally {
    busy.set(false);
  }
}

const repairActions: Record<RepairKey, MessageKey> = {
  connection: "secnet.actionConnection",
  systemProxy: "secnet.actionProxy",
  dns: "secnet.actionDns",
};

/** Runs the chosen repairs after one confirmation; `null` when the user calls it off. The cache
 * repair and the proxy repair do not block each other, and the page checks the outcome again. */
export async function repairNetwork(
  keys: RepairKey[] = REPAIR_KEYS,
  onProgress?: RepairProgress
): Promise<RepairReport | null> {
  if (busy() || tunBusy()) return null;
  const targets = REPAIR_KEYS.filter(key => keys.includes(key));
  if (!targets.length) return null;
  busy.set(true);
  networkError.set("");
  const report: RepairReport = [];
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const approved = await confirm({
      title: "secnet.repairTitle",
      body: "secnet.repairConfirm",
      confirmLabel: "confirmation.continue",
      details: targets.map(key => repairActions[key]),
    });
    if (!approved) return null;
    // The system cache goes first, so later node connections use fresh lookups. The user's own
    // DNS server is left alone.
    if (targets.includes("dns")) {
      onProgress?.("dns");
      try {
        await core.network.flushDnsCache();
        report.push({ key: "dns" });
      } catch (error) {
        report.push({ key: "dns", error: message(error) });
      }
    }
    const proxyTargets = targets.filter(key => key !== "dns");
    if (proxyTargets.length) {
      for (const key of proxyTargets) onProgress?.(key);
      try {
        // Someone who is disconnected is not connected by the repair; a failed connection is
        // rebuilt, because that is what was asked.
        const reconnect = connected() || (targets.includes("connection") && phase() === "FAILED");
        const mode = connectionMode();
        if (reconnect && !rawProfile()) throw new Error("native.importSubscriptionFirst");
        const config = rawProfile() ? profileConfig() : undefined;
        // Disconnecting restores the proxy backup ClashNova saved and undoes its own TUN and DNS
        // takeover.
        applySnapshot(await core.connection.disconnect());
        await core.connection.setMode(mode);
        if (config) await core.profile.save(config);
        if (reconnect) applySnapshot(await core.connection.connect(mode));
        report.push(...proxyTargets.map(key => ({ key })));
      } catch (error) {
        report.push(...proxyTargets.map(key => ({ key, error: message(error) })));
        await reconcileConnectionError(error);
      }
    }
    networkError.set(report.find(item => item.error)?.error || "");
    void refreshLogs();
    return report;
  } finally {
    busy.set(false);
  }
}
