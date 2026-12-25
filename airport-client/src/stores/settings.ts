import { REPAIR_KEYS, type RepairKey, type RepairReport, type RepairProgress } from "../lib/network-repair";
import { defineStore, storeToRefs } from "pinia";
import { ref, computed } from "vue";
import {
  DEFAULT_PROXY_PORT,
  DEFAULT_TUN_MTU,
  defaultTunSettings,
  parseRouteExclude,
  validateProxyPort,
  validateTunMtu,
  proxyAddress,
  type NetworkSettings,
  type TunSettings,
} from "../lib/network-settings";
import { defaultNetworkSecurity, type NetworkSecurity } from "../lib/network-security";
import { type AppPolicy } from "../lib/app-policies";
import { networkSettingsStoreKey, networkSecurityStoreKey } from "../lib/settings-store";
import { confirmation } from "../lib/confirmation";
import { tunServiceBusy } from "../lib/tun-service";
import { type Text } from "../i18n";
import { useCoreStore } from "./core";
import { useI18nStore } from "./i18n";
import { useSubscriptionsStore } from "./subscriptions";
import { useLogsStore } from "./logs";
import { useConnectionStore } from "./connection";

// settings: network settings / app policies / autostart / diagnostics / tray. Saving, applying, and diagnostics depend on the backend bridge and persistent storage.
export const useSettingsStore = defineStore(
  "settings",
  () => {
    const networkSettings = ref<NetworkSettings>({
      proxyPort: DEFAULT_PROXY_PORT,
      allowLan: false,
      tun: defaultTunSettings(),
    });
    const networkSecurity = ref<NetworkSecurity>(defaultNetworkSecurity());
    const appPolicies = ref<Record<string, AppPolicy>>({});
    const draftProxyPort = ref(String(DEFAULT_PROXY_PORT));
    const draftAllowLan = ref(false);
    const draftTun = ref<TunSettings>(defaultTunSettings());
    const draftTunMtu = ref(String(DEFAULT_TUN_MTU));
    const draftTunExclude = ref("");
    const networkLoaded = ref(false);
    const networkError = ref<Text>("");
    const showTraySpeed = ref(false);
    const autostartEnabled = ref(false);
    const autostartReady = ref(false);
    const autostartBusy = ref(false);
    const autostartError = ref<Text>("");
    const proxyDiagnostic = ref<Text>("settings.checkingSystemProxy");
    const diagnosticBusy = ref(false);

    function storedNetwork(value: unknown): NetworkSettings | null {
      if (!value || typeof value !== "object") return null;
      const item = value as NetworkSettings;
      if (typeof item.proxyPort !== "number" || typeof item.allowLan !== "boolean") return null;
      return {
        proxyPort: item.proxyPort,
        allowLan: item.allowLan,
        tun: { ...defaultTunSettings(), ...(item.tun ?? {}) },
      };
    }
    function sameNetwork(left: NetworkSettings, right: NetworkSettings) {
      const a = storedNetwork(left),
        b = storedNetwork(right);
      return (
        !!a &&
        !!b &&
        a.proxyPort === b.proxyPort &&
        a.allowLan === b.allowLan &&
        JSON.stringify(a.tun) === JSON.stringify(b.tun)
      );
    }
    function applyNetworkSettings(settings: NetworkSettings) {
      // An older native build does not send the device options.
      const tun = { ...defaultTunSettings(), ...(settings.tun ?? {}) };
      networkSettings.value = { ...settings, tun };
      draftProxyPort.value = String(settings.proxyPort);
      draftAllowLan.value = settings.allowLan;
      draftTun.value = { ...tun, routeExclude: [...tun.routeExclude] };
      draftTunMtu.value = String(tun.mtu);
      draftTunExclude.value = tun.routeExclude.join("\n");
    }
    const networkDirty = computed(() => {
      const saved = networkSettings.value,
        tun = saved.tun,
        draft = draftTun.value;
      return (
        draftProxyPort.value !== String(saved.proxyPort) ||
        draftAllowLan.value !== saved.allowLan ||
        draft.stack !== tun.stack ||
        draft.strictRoute !== tun.strictRoute ||
        draft.ipv6 !== tun.ipv6 ||
        draft.autoRedirect !== tun.autoRedirect ||
        draft.killSwitch !== tun.killSwitch ||
        draft.dnsMode !== tun.dnsMode ||
        draft.dnsRemote !== tun.dnsRemote ||
        draft.dnsDomestic !== tun.dnsDomestic ||
        draftTunMtu.value.trim() !== String(tun.mtu) ||
        draftTunExclude.value.trim() !== tun.routeExclude.join("\n")
      );
    });
    const localProxyAddress = computed(() => proxyAddress(networkSettings.value.proxyPort));

    async function refreshProxyDiagnostics() {
      const { bridge } = useConnectionStore();
      if (diagnosticBusy.value) return;
      diagnosticBusy.value = true;
      try {
        proxyDiagnostic.value = await (await bridge()).network.proxyDiagnostics();
      } catch (error) {
        proxyDiagnostic.value = String(error);
      } finally {
        diagnosticBusy.value = false;
      }
    }

    async function saveNetworkSettings() {
      const connection = useConnectionStore();
      const { bridge, persistSetting } = connection;
      const core = useCoreStore();
      const { busy, connected, message } = storeToRefs(core);
      const { t } = useI18nStore();
      if (busy.value || connected.value || !networkLoaded.value) return;
      networkError.value = "";
      busy.value = true;
      try {
        const settings: NetworkSettings = {
          proxyPort: validateProxyPort(draftProxyPort.value),
          allowLan: draftAllowLan.value,
          tun: {
            ...draftTun.value,
            mtu: validateTunMtu(draftTunMtu.value),
            routeExclude: parseRouteExclude(draftTunExclude.value),
          },
        };
        if (
          !(await confirmation.request({
            title: "confirmation.networkTitle",
            body: "confirmation.networkBody",
            confirmLabel: "settings.saveNetworkSettings",
            details: [
              `${t("settings.proxyPort")}: ${settings.proxyPort}`,
              ...(settings.allowLan && !networkSettings.value.allowLan ? ["confirmation.lanWarning"] : []),
              ...(!settings.tun.killSwitch && networkSettings.value.tun.killSwitch
                ? ["confirmation.guardWarning"]
                : []),
              ...(!settings.tun.strictRoute ||
              settings.tun.routeExclude.some(prefix => !networkSettings.value.tun.routeExclude.includes(prefix))
                ? ["confirmation.routeWarning"]
                : []),
            ],
          }))
        )
          return;
        applyNetworkSettings(await (await bridge()).network.saveSettings(settings));
        await persistSetting(networkSettingsStoreKey, networkSettings.value);
        message.value = "settings.networkSaved";
      } catch (error) {
        networkError.value = error instanceof Error ? error.message : String(error);
      } finally {
        busy.value = false;
      }
    }

    async function setNetworkSecurity(patch: Partial<NetworkSecurity>) {
      const { persistSetting } = useConnectionStore();
      const next = { ...networkSecurity.value, ...patch };
      await persistSetting(networkSecurityStoreKey, next);
      networkSecurity.value = next;
    }

    // Process-level network management: records an app's routing policy. inherit (follow the rules) is the default and is not persisted.
    async function setAppPolicy(app: string, policy: AppPolicy) {
      const connection = useConnectionStore();
      const { bridge, reconcileConnectionError } = connection;
      const { busy } = storeToRefs(useCoreStore());
      if (!app || busy.value || tunServiceBusy.value) throw new Error("native.connectionBusy");
      busy.value = true;
      try {
        const result = await (await bridge()).network.setApplicationPolicy(app, policy);
        appPolicies.value = result.policies;
        return result;
      } catch (error) {
        await reconcileConnectionError(error);
        throw error;
      } finally {
        busy.value = false;
      }
    }

    // Kill switch and IPv6 actually take effect through the existing TUN settings; not changeable while connected (consistent with the settings page).
    async function setTunProtection(patch: Partial<Pick<TunSettings, "killSwitch" | "ipv6">>) {
      const connection = useConnectionStore();
      const { bridge, persistSetting } = connection;
      const { busy, connected, connectionMode } = storeToRefs(useCoreStore());
      if (busy.value || connected.value || !networkLoaded.value || connectionMode.value !== "tun") return;
      busy.value = true;
      networkError.value = "";
      try {
        if (
          !(await confirmation.request({
            title: "confirmation.networkTitle",
            body: "confirmation.networkBody",
            details: patch.killSwitch === false ? ["confirmation.guardWarning"] : [],
          }))
        )
          return;
        const settings: NetworkSettings = {
          ...networkSettings.value,
          tun: { ...networkSettings.value.tun, ...patch },
        };
        applyNetworkSettings(await (await bridge()).network.saveSettings(settings));
        await persistSetting(networkSettingsStoreKey, networkSettings.value);
      } catch (error) {
        networkError.value = error instanceof Error ? error.message : String(error);
      } finally {
        busy.value = false;
      }
    }

    /** Runs the repairs one by one. The cache repair and the proxy repair do not block each
     * other, and the page re-checks the outcome. */
    async function repairNetwork(
      keys: RepairKey[] = REPAIR_KEYS,
      onProgress?: RepairProgress
    ): Promise<RepairReport | null> {
      const connection = useConnectionStore();
      const { bridge, applySnapshot, buildProfileConfig, reconcileConnectionError } = connection;
      const { busy, connected, connectionMode, phase } = storeToRefs(useCoreStore());
      const { rawProfile } = storeToRefs(useSubscriptionsStore());
      const { logs } = storeToRefs(useLogsStore());
      if (busy.value || tunServiceBusy.value) return null;
      const targets = REPAIR_KEYS.filter(key => keys.includes(key));
      if (!targets.length) return null;
      busy.value = true;
      networkError.value = "";
      const report: RepairReport = [];
      try {
        if (
          !(await confirmation.request({
            title: "secnet.repairTitle",
            body: "secnet.repairConfirm",
            details: targets.map(
              key =>
                (
                  ({
                    connection: "secnet.actionConnection",
                    systemProxy: "secnet.actionProxy",
                    dns: "secnet.actionDns",
                  }) as const
                )[key]
            ),
          }))
        )
          return null;
        const client = await bridge();
        // Flush the system cache first, so later node connections use fresh lookups. The user's
        // own DNS server is left alone.
        if (targets.includes("dns")) {
          onProgress?.("dns");
          try {
            await client.network.flushDnsCache();
            report.push({ key: "dns" });
          } catch (error) {
            report.push({ key: "dns", error: error instanceof Error ? error.message : String(error) });
          }
        }
        const proxyTargets = targets.filter(key => key !== "dns");
        if (proxyTargets.length) {
          for (const key of proxyTargets) onProgress?.(key);
          try {
            // A user who is disconnected is not connected automatically by the one-click repair;
            // a failed connection is rebuilt, because that is what the repair was asked to do.
            const reconnect = connected.value || (targets.includes("connection") && phase.value === "FAILED");
            const mode = connectionMode.value;
            if (reconnect && !rawProfile.value) throw new Error("native.importSubscriptionFirst");
            const config = rawProfile.value ? buildProfileConfig() : undefined;
            // disconnect restores the proxy backup ClashNova saved and undoes its own TUN and DNS
            // takeover.
            applySnapshot(await client.connection.disconnect());
            await client.connection.setMode(mode);
            if (config) await client.profile.save(config);
            if (reconnect) applySnapshot(await client.connection.connect(mode));
            report.push(...proxyTargets.map(key => ({ key })));
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            report.push(...proxyTargets.map(key => ({ key, error: detail })));
            await reconcileConnectionError(error);
          }
        }
        networkError.value = report.find(item => item.error)?.error || "";
        logs.value = await client.log.read().catch(() => logs.value);
        return report;
      } finally {
        busy.value = false;
      }
    }

    async function toggleAutostart() {
      if (!autostartReady.value || autostartBusy.value) return;
      autostartBusy.value = true;
      autostartError.value = "";
      try {
        if (
          !(await confirmation.request({
            title: "confirmation.startupTitle",
            body: autostartEnabled.value ? "confirmation.startupDisable" : "confirmation.startupEnable",
          }))
        )
          return;
        const plugin = await import("@tauri-apps/plugin-autostart");
        if (autostartEnabled.value) await plugin.disable();
        else await plugin.enable();
        autostartEnabled.value = await plugin.isEnabled();
      } catch (error) {
        autostartError.value = String(error);
      } finally {
        autostartBusy.value = false;
      }
    }

    return {
      networkSettings,
      networkSecurity,
      appPolicies,
      draftProxyPort,
      draftAllowLan,
      draftTun,
      draftTunMtu,
      draftTunExclude,
      networkLoaded,
      networkError,
      showTraySpeed,
      autostartEnabled,
      autostartReady,
      autostartBusy,
      autostartError,
      proxyDiagnostic,
      diagnosticBusy,
      storedNetwork,
      sameNetwork,
      applyNetworkSettings,
      networkDirty,
      localProxyAddress,
      refreshProxyDiagnostics,
      saveNetworkSettings,
      setNetworkSecurity,
      setAppPolicy,
      setTunProtection,
      repairNetwork,
      toggleAutostart,
    };
  },
  { persist: { key: "airport.settings", pick: ["showTraySpeed"] } }
);
