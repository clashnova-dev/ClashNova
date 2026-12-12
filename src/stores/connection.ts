import { applyCustomRuleSets, type CustomRuleSet } from "../lib/custom-rule-sets";
import { useCustomRulesStore } from "./custom-rules";
import { defineStore, storeToRefs } from "pinia";
import { nextTick, onScopeDispose, ref, watch } from "vue";
import { prepareConnection } from "../lib/connection-startup";
import { resolveProxyPort } from "../lib/port-conflict";
import { confirmation } from "../lib/confirmation";
import { restoreCrashConnection } from "../lib/crash-recovery";
import { createBridge } from "../bridge";
import { type Snapshot, type ExternalProfile, type ChainGroup } from "../types";
import { notifications, loadNotificationPreference, prepareNotifications, dismissNotice } from "../lib/notifications";
import { ensureTunService, refreshTunService, tunServiceBusy } from "../lib/tun-service";
import {
  AUTOMATIC_NODE_ID,
  activeChain,
  configureSelection,
  outboundTag,
  selectionPlan,
} from "../lib/automatic-selection";
import { preferencesKey } from "../lib/preferences";
import { PREFS_MIGRATED_KEY } from "../constants/storage";
import { loadExternalSubscriptions, loadActiveSubscription } from "../lib/subscriptions-store";
import {
  appPoliciesStoreKey,
  loadStoredPreferences,
  networkSecurityStoreKey,
  networkSettingsStoreKey,
  openSettingsStore,
  rememberStored,
  writeStored,
  readLegacyClientValue,
  removeLegacyClientValue,
  type SettingStore,
  type StoreStatus,
} from "../lib/settings-store";
import { defaultNetworkSecurity, parseNetworkSecurity } from "../lib/network-security";
import { liveAppPolicyRules, parseAppPolicies, type AppPolicy } from "../lib/app-policies";
import { parseProfileConfig, parseSingBoxProfile } from "../lib/profiles";
import { msg, type Text } from "../i18n";
import { builtinRouteRules, usesBuiltinRouting } from "../lib/routing-rules";
import { mergeProfileRuleSets } from "../lib/profile-routing";
import { ruleSetConfig } from "../lib/rule-sets";
import { isNative, currentPlatform } from "../lib/platform";
import { useCoreStore } from "./core";
import { useI18nStore } from "./i18n";
import { useNodesStore } from "./nodes";
import { useLogsStore } from "./logs";
import { useSubscriptionsStore } from "./subscriptions";
import { useSettingsStore } from "./settings";
import { useAccountStore, defaultServer } from "./account";
import { useProbeStore } from "./probe";
import { useChainStore } from "./chain";
import { useUiStore } from "./ui";
import { useWindowStore } from "./window";
import { useUpdateStore } from "./update";

// connection: app runtime core — connection bridge, connection control, profile building, preference caching, tray, notifications, and startup/teardown orchestration.
// This is the convergence point that all feature stores depend on (the sink of the DAG), so the required state is bound once at the top of setup and the method bodies are left as-is.
let failureNoticeId = 0;

export const useConnectionStore = defineStore(
  "connection",
  () => {
    const core = useCoreStore();
    const {
      phase,
      message,
      busy,
      connectionAction,
      connectionProgress,
      guardBlocking,
      guardArmed,
      connectionMode,
      connected,
    } = storeToRefs(core);
    const { showError } = core;
    const i18n = useI18nStore();
    const { locale } = storeToRefs(i18n);
    const { t, tx } = i18n;
    const nodesStore = useNodesStore();
    const { nodes, selectedNode, nodeSort } = storeToRefs(nodesStore);
    const logsStore = useLogsStore();
    const { logs } = storeToRefs(logsStore);
    const { addActivity, logLine } = logsStore;
    const subs = useSubscriptionsStore();
    const { rawProfile, profileKind, activeExternalId, externalProfiles, profileLabel } = storeToRefs(subs);
    const { activateExternal, acceptDeepLinks } = subs;
    const settings = useSettingsStore();
    const {
      networkSettings,
      appPolicies,
      networkSecurity,
      networkLoaded,
      networkError,
      showTraySpeed,
      autostartEnabled,
      autostartReady,
      autostartError,
    } = storeToRefs(settings);
    const { applyNetworkSettings, storedNetwork, sameNetwork, refreshProxyDiagnostics } = settings;
    const account = useAccountStore();
    const { baseUrl, email, access, localMode } = storeToRefs(account);
    const { restoreSession } = account;
    const probe = useProbeStore();
    const { probeStates, probeSummary, probeConcurrency } = storeToRefs(probe);
    const chainStore = useChainStore();
    const { chain, chainGroups, chainActive, chainSummary } = storeToRefs(chainStore);
    const ui = useUiStore();
    const { tab, theme, selectedNodeName, label } = storeToRefs(ui);
    const windowStore = useWindowStore();
    const { watchWindowSize, loadRemembered, revealAfterBoot, startContextGuard, revealMain, syncWindowMode } =
      windowStore;
    const { installedVersion } = storeToRefs(useUpdateStore());

    const routeMode = ref<"rule" | "global" | "direct">("rule");
    const chinaGeosite = ref(true);
    const adBlock = ref(false);

    let settingsStore: SettingStore | null = null;
    const preferenceStoreStatus: StoreStatus = { useStore: false };
    async function persistSetting(key: string, value: unknown) {
      await writeStored(settingsStore, key, value, preferenceStoreStatus);
    }

    // Core transport layer: desktop goes through Tauri IPC, preview uses an in-memory mock (with app-policy reads and log-line generation injected).
    const { bridge } = createBridge({
      appPolicies: () => appPolicies.value,
      logLine,
    });

    let failureReported = false;
    function reportConnectionFailure(detail: Text) {
      if (cancelRequested.value || (typeof detail === "string" && detail.includes("connectCancelled"))) {
        failureReported = true;
        return;
      }
      // One failure is reported once. Each new failure gets its own notification key, or the
      // global de-duplication would swallow a quick retry.
      if (failureReported) return;
      failureReported = true;
      void notifications.show({
        body: tx(detail || "connectionError.unknown"),
        kind: "error",
        native: false,
        key: `connection-failure:${++failureNoticeId}`,
      });
    }

    function applySnapshot(snapshot: Snapshot) {
      if (snapshot.phase !== "FAILED") failureReported = false;
      if (snapshot.phase === "CONNECTED" && snapshot.mode) connectionMode.value = snapshot.mode;
      phase.value = snapshot.phase;
      guardBlocking.value = snapshot.blocked === true;
      guardArmed.value = snapshot.guarded === true;
      if (["CONNECTED", "IDLE", "FAILED"].includes(snapshot.phase)) connectionProgress.value = "";
      message.value = snapshot.phase === "CONNECTED" ? "status.ready" : snapshot.message;
      if (snapshot.logs) logs.value = snapshot.logs;
      if (snapshot.phase === "FAILED") reportConnectionFailure(snapshot.message);
    }

    let stopListen: (() => void) | undefined;
    let stopProgressListen: (() => void) | undefined;
    let stopTrayListen: (() => void) | undefined;
    let stopDeepLink: (() => void) | undefined;
    let cacheReady = false;

    watch(
      message,
      value => {
        if (value) addActivity(value);
        if (!cacheReady) return;
        if (
          value &&
          (connectionAction.value !== "connect" || phase.value === "CONNECTED") &&
          !["PREPARING", "CONNECTING", "RECONNECTING", "FAILED"].includes(phase.value)
        )
          void notifications.show({
            body: tx(value),
            kind: phase.value === "FAILED" ? "error" : "info",
          });
      },
      { flush: "sync" }
    );
    watch(phase, (current, previous) => {
      if (!cacheReady || current === previous) return;
      // Abnormal disconnects (drop and reconnect) also fire a system notification: the wording is clearer when the kill switch is blocking the network; a manual disconnect → IDLE.
      const body =
        current === "CONNECTED"
          ? "notifications.proxyConnected"
          : current === "FAILED"
            ? "notifications.connectionFailed"
            : current === "RECONNECTING"
              ? guardBlocking.value
                ? "notifications.guardBlocking"
                : "notifications.connectionDropped"
              : current === "IDLE" && previous !== "IDLE"
                ? "notifications.proxyDisconnected"
                : "";
      if (body)
        void notifications.show({
          body: t(body),
          native: true,
          toast: false,
          kind: current === "CONNECTED" ? "success" : current === "IDLE" ? "info" : "error",
          key: `connection:${current}`,
        });
    });

    // Per-profile node selection / proxy chain / chain-group cache. Changed to reactive refs, automatically
    // persisted to localStorage by the persistedstate plugin (see persist.pick in defineStore at the end of the file).
    const selectedNodes = ref<Record<string, string>>({});
    const chains = ref<Record<string, string[]>>({});
    const chainGroupsByProfile = ref<Record<string, ChainGroup[]>>({});
    const profileCacheKey = () =>
      profileKind.value === "external" ? activeExternalId.value : `airport:${baseUrl.value}:${email.value}`;
    function cachedNode(candidates: typeof nodes.value, fallback = true) {
      const cached = selectedNodes.value[profileCacheKey()];
      if (cached === AUTOMATIC_NODE_ID && candidates.some(node => node.agentOnline)) return AUTOMATIC_NODE_ID;
      return (
        candidates.find(node => node.id === cached && node.agentOnline)?.id ||
        (fallback ? candidates.find(node => node.agentOnline)?.id : "") ||
        ""
      );
    }
    // Restore the saved chain for this profile, dropping any hop that is no longer present.
    function cachedChain(candidates: typeof nodes.value) {
      const ids = new Set(candidates.map(node => node.id));
      return (chains.value[profileCacheKey()] || []).filter(id => ids.has(id));
    }
    function cachedChainGroups() {
      return (chainGroupsByProfile.value[profileCacheKey()] || []).map(group => ({
        ...group,
        nodes: [...group.nodes],
      }));
    }
    // Forget everything cached for a removed profile, not just its node selection.
    function dropSelectedNode(id: string) {
      delete selectedNodes.value[id];
      delete chains.value[id];
      delete chainGroupsByProfile.value[id];
    }
    // Write the current profile's selection / chain / chain groups into the per-profile cache maps;
    // the other scalar preferences (theme/locale/routeMode…) are cached directly by each store's persist, so there's no need to aggregate them here.
    // The actual persistence is done automatically by the persistedstate plugin deep-watching these refs.
    function persistPreferences() {
      if (!cacheReady || persistSuspended) return;
      const key = profileCacheKey();
      if (selectedNode.value) selectedNodes.value[key] = selectedNode.value;
      chains.value[key] = chain.value;
      chainGroupsByProfile.value[key] = chainGroups.value;
    }
    watch([selectedNode, chain, chainGroups], persistPreferences, { deep: true });
    // Profile teardown (deleting the active subscription, logging out) clears selection/chain
    // while the cache key has already moved to the next profile; without suspension the watcher
    // above would write those empty values into the NEXT profile's cache, wiping its saved
    // chain and chain-group presets.
    let persistSuspended = false;
    async function withPersistSuspended<T>(fn: () => Promise<T> | T): Promise<T> {
      persistSuspended = true;
      try {
        return await fn();
      } finally {
        // The preference watcher flushes before the next tick; only then may persisting resume.
        await nextTick();
        persistSuspended = false;
      }
    }

    // Native menu items cannot look copy up themselves, so their text is sent from the dictionary.
    const trayLabels = {
      open: "tray.open",
      system: "tray.system",
      tun: "tray.tun",
      "route-title": "tray.routeTitle",
      global: "tray.global",
      rule: "tray.rule",
      direct: "connections.direct",
      profile: "tray.profile",
      "node-list": "tray.nodeList",
      connect: "tray.connect",
      disconnect: "tray.disconnect",
      more: "tray.more",
      sub: "tray.subscriptions",
      settings: "tray.settings",
      help: "tray.help",
      quit: "tray.quit",
      connected: "tray.connected",
      reconnecting: "status.reconnecting",
      failed: "tray.failed",
      idle: "tray.idle",
    } as const;
    // Tray updates are serialized: the 10-source watcher below fires this concurrently, and two
    // overlapping `sync_tray` invokes could land out of order, leaving stale tray state.
    let trayQueue: Promise<void> = Promise.resolve();
    function syncTray(): Promise<void> {
      if (trayStopped) return Promise.resolve();
      trayQueue = trayQueue.then(pushTrayState);
      return trayQueue;
    }
    let trayRetry: ReturnType<typeof setTimeout> | undefined;
    let trayStopped = false;
    function stopTraySync() {
      trayStopped = true;
      clearTimeout(trayRetry);
      trayRetry = undefined;
    }
    // 销毁后禁止排队任务和晚返回的 IPC 再启动重试，避免残留定时器持有旧 store。
    onScopeDispose(stopTraySync);
    async function pushTrayState() {
      if (!isNative || trayStopped) return;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        if (trayStopped) return;
        const applied = await invoke<boolean>("sync_tray", {
          snapshot: {
            showTraySpeed: showTraySpeed.value,
            labels: Object.fromEntries(Object.entries(trayLabels).map(([id, key]) => [id, t(key)])),
            mode: connectionMode.value,
            route: routeMode.value,
            node: tx(selectedNodeName.value),
            selected: selectedNode.value,
            profile: tx(profileLabel.value),
            nodes: [
              ...(nodes.value.length
                ? [
                    {
                      id: AUTOMATIC_NODE_ID,
                      name: t("nodes.automatic"),
                      enabled: nodes.value.some(node => node.agentOnline),
                    },
                  ]
                : []),
              ...nodes.value.map(node => ({
                id: node.id,
                name: node.name,
                enabled: node.agentOnline,
              })),
            ],
            ready: !!rawProfile.value && !!selectedNode.value,
            busy: busy.value,
          },
        });
        // The backend skips the refresh (false) when an in-flight connect holds the core
        // lock; retry shortly so the tray does not stay one state behind.
        if (!trayStopped && !applied && !trayRetry) {
          trayRetry = setTimeout(() => {
            trayRetry = undefined;
            void syncTray();
          }, 200);
        }
      } catch (error) {
        if (!trayStopped) addActivity(msg("log.trayUpdateFailed", { error: String(error) }));
      }
    }
    watch(
      [
        phase,
        busy,
        connectionMode,
        routeMode,
        selectedNodeName,
        rawProfile,
        locale,
        profileLabel,
        nodes,
        showTraySpeed,
      ],
      syncTray
    );
    async function trayAction(action: string) {
      if (busy.value) {
        // The tray's disconnect doubles as "cancel the connect in flight".
        if ((action === "disconnect" || action === "toggle-connection") && connectionAction.value === "connect")
          await toggle();
        return;
      }
      if (action === "toggle-connection" && rawProfile.value && selectedNode.value) await toggle();
      else if (action === "toggle-route") await setRouteMode(routeMode.value === "rule" ? "global" : "rule");
      else if (action === "connect" && !connected.value && rawProfile.value) await toggle();
      else if (action === "disconnect" && connected.value) await toggle();
      else if (["system", "manual", "tun"].includes(action))
        await setConnectionMode(action === connectionMode.value ? "manual" : (action as "system" | "manual" | "tun"));
      else if (action.startsWith("select-node:")) await selectNode(action.slice("select-node:".length));
      else if (action === "rule" || action === "global" || action === "direct") await setRouteMode(action);
      else if (action === "nodes" || action === "settings" || action === "sub" || action === "help") tab.value = action;
      await syncTray();
    }

    // Wire the active chain into [cfg] so each hop dials through the previous one via sing-box detour.
    function applyChain(cfg: any, external: boolean): string | null {
      if (chain.value.length < 2) return null;
      const tags = chain.value.map(id => outboundTag(id, external));
      const byTag = new Map<string, any>((cfg.outbounds ?? []).map((o: any) => [o.tag, o]));
      if (!tags.every(tag => byTag.has(tag))) return null;
      for (let i = 1; i < tags.length; i++) byTag.get(tags[i]).detour = tags[i - 1];
      return chain.value[chain.value.length - 1];
    }

    function buildProfileConfig(customRules = useCustomRulesStore().entries) {
      if (isNative && !useCustomRulesStore().ready) throw new Error("error.preferencesNotSaved");
      const cfg: any = parseProfileConfig(rawProfile.value, profileKind.value === "external");
      // External profiles may expose a local Clash API or other experimental listener.
      delete cfg.experimental;
      delete cfg.services;
      const external = profileKind.value === "external";
      if (chain.value.length && activeChain(chain.value, selectedNode.value).length === 0) chain.value = [];
      const chainExit = applyChain(cfg, external);
      cfg.route ??= {};
      const builtinRouting = usesBuiltinRouting(external, cfg.route);
      // Direct still has sing-box carrying the traffic: only the default outbound becomes direct,
      // and neither the system proxy nor the TUN is turned off.
      if (routeMode.value === "direct") cfg.route.final = "direct";
      else if (routeMode.value === "global" || !external || !cfg.route.final) cfg.route.final = "select";
      const ruleToggles = {
        chinaGeosite: chinaGeosite.value,
        adBlock: adBlock.value,
      };
      cfg.route.rules =
        routeMode.value === "rule"
          ? [
              ...(builtinRouting
                ? mergeProfileRuleSets(cfg.route, builtinRouteRules(true, ruleToggles), ruleSetConfig(ruleToggles).defs)
                : []),
              ...(profileKind.value === "external" && Array.isArray(cfg.route.rules) ? cfg.route.rules : []),
            ]
          : [];
      configureSelection(cfg, chainExit ?? selectedNode.value, nodes.value, external);
      applyCustomRuleSets(cfg, customRules, routeMode.value === "rule");
      // Process-level policy: inject per-app process rules at the very front, taking priority over the default and China-direct rules.
      cfg.route.rules = [...liveAppPolicyRules(appPolicies.value), ...cfg.route.rules];
      cfg.inbounds = [
        {
          type: "mixed",
          tag: "mixed-in",
          listen: networkSettings.value.allowLan ? "0.0.0.0" : "127.0.0.1",
          listen_port: networkSettings.value.proxyPort,
        },
      ];
      return JSON.stringify(cfg);
    }

    async function reconcileConnectionError(error: unknown) {
      try {
        applySnapshot(await (await bridge()).connection.state());
      } catch (stateError) {
        addActivity(msg("log.stateReadFailed", { error: String(stateError) }));
      }
      showError(error instanceof Error ? error.message : String(error));
    }

    // Re-apply a rebuilt profile without tearing the tunnel down: the backend swaps cores under
    // the same handover transaction as a mode switch (same target mode = online reload), so a
    // route-mode/chain/rule-set change never falls back to a direct connection in between and
    // the kill switch stays armed. Returns false when the privileged service is not installed
    // (plain system-proxy setups), where the caller falls back to a restart.
    async function protectedReapply(next: string): Promise<boolean> {
      if (!connected.value || !["system", "tun"].includes(connectionMode.value)) return false;
      const client = await bridge();
      try {
        await client.connection.setMode(connectionMode.value, next);
      } catch (error) {
        // Preflight failures keep the old connection and config, so a restart is safe. The
        // privileged service being absent or unusable is the NORMAL state for plain
        // system-proxy setups (it is only installed for TUN); those must fall back to the
        // disconnect-save-reconnect path instead of surfacing an error.
        const detail = String(error);
        if (detail.includes("tunServiceNotInitialized")) return false;
        if (
          connectionMode.value === "system" &&
          ["native.tunServiceNotInstalled", "native.tunCredentialsCorrupt", "native.tunServiceOutdated"].some(key =>
            detail.includes(key)
          )
        )
          return false;
        throw error;
      }
      applySnapshot(await client.connection.state());
      logs.value = await client.log.read();
      return true;
    }

    // Rebuild the profile from the current selection/chain and push it to the core.
    async function reapplyProfile() {
      await applyProfileConfig(buildProfileConfig());
    }

    async function applyProfileConfig(next: string) {
      if (await protectedReapply(next)) return;
      const client = await bridge();
      const wasConnected = connected.value;
      if (wasConnected) applySnapshot(await client.connection.disconnect());
      await client.profile.save(next);
      if (wasConnected) applySnapshot(await client.connection.connect(connectionMode.value));
      logs.value = await client.log.read();
    }

    async function commitCustomRuleSets(next: CustomRuleSet[]) {
      if (busy.value) throw new Error("native.connectionBusy");
      const rules = useCustomRulesStore(),
        previous = rules.entries;
      const previousConfig = rawProfile.value ? buildProfileConfig(previous) : "";
      const wasConnected = connected.value;
      busy.value = true;
      let committed = false;
      try {
        const config = rawProfile.value ? buildProfileConfig(next) : "";
        if (isNative && config) {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("validate_subscription", { config });
        }
        await rules.persist(next);
        committed = true;
        if (config) await applyProfileConfig(config);
      } catch (error) {
        if (committed) {
          // Writing to disk and restoring at runtime are attempted apart, so a disk failure
          // cannot keep the old connection from coming back.
          const failures: unknown[] = [error];
          try {
            await rules.persist(previous);
          } catch (restoreError) {
            failures.push(restoreError);
          }
          if (previousConfig) {
            try {
              const client = await bridge();
              applySnapshot(await client.connection.state());
              await applyProfileConfig(previousConfig);
              if (wasConnected && !connected.value)
                applySnapshot(await client.connection.connect(connectionMode.value));
            } catch (restoreError) {
              failures.push(restoreError);
            }
          }
          if (failures.length > 1)
            throw new Error(failures.map(e => (e instanceof Error ? e.message : String(e))).join("; "));
        }
        throw error;
      } finally {
        busy.value = false;
      }
    }

    // Flip the exit node on the already-running core via the Clash API selector, keeping the
    // connection alive (existing flows continue, new ones use the new node). Eligible only when
    // connected to a concrete node with no active multi-hop chain — switching to the auto URLTest
    // group or changing a chain alters outbound topology, which the selector default cannot express.
    // Returns true on success; callers fall back to a full re-apply (restart) otherwise.
    async function tryHotSwitchNode(): Promise<boolean> {
      if (!connected.value || selectedNode.value === AUTOMATIC_NODE_ID || chainActive.value) return false;
      const client = await bridge();
      const external = profileKind.value === "external";
      const config = JSON.parse(buildProfileConfig());
      for (const change of selectionPlan(config, outboundTag(selectedNode.value, external), external)) {
        await client.connection.selectNode(change.tag, change.selector);
      }
      // Mirror the choice to the on-disk config so a core restart (crash recovery) keeps this
      // node. `mirror` is allowed while connected (plain `save` is rejected then). Failures are
      // logged, not surfaced: the live switch already took effect, so this must not block the UI.
      void client.profile
        .mirror(buildProfileConfig())
        .catch(error => addActivity(msg("log.profileMirrorFailed", { error: String(error) })));
      return true;
    }

    // Returns false when the switch failed and the old config is still the one running.
    async function applySelectedNode(): Promise<boolean> {
      if (!rawProfile.value || !selectedNode.value) {
        message.value = "subscriptions.importFirst";
        return false;
      }
      const node =
        selectedNode.value === AUTOMATIC_NODE_ID
          ? { name: t("nodes.automatic") }
          : nodes.value.find(n => n.id === selectedNode.value);
      if (!node) return false;
      try {
        let hotSwitched = false;
        try {
          hotSwitched = await tryHotSwitchNode();
        } catch {
          // Hot-switch unavailable or rejected (core busy, unknown tag): fall back to a full restart.
          hotSwitched = false;
        }
        if (!hotSwitched) await reapplyProfile();
        message.value = msg("nodes.switchedTo", { name: node.name });
        addActivity(msg("log.nodeSwitched", { name: node.name }));
        return true;
      } catch (error) {
        await reconcileConnectionError(error);
        return false;
      }
    }

    // Replace the proxy chain (ordered entry → exit) and apply it live. Serialized through
    // `busy` like every other mutating action, so applying a chain cannot interleave with a
    // concurrent connect/disconnect/node switch.
    async function commitChain(ids: string[]) {
      if (busy.value) return;
      busy.value = true;
      const previousNode = selectedNode.value;
      const previousChain = [...chain.value];
      try {
        if (ids.length >= 2) selectedNode.value = ids[ids.length - 1];
        chain.value = [...ids];
        if (!rawProfile.value) return;
        if (!chainActive.value && !selectedNode.value) return;
        try {
          await reapplyProfile();
          message.value = chainActive.value ? "nodes.chainApplied" : "nodes.chainCleared";
          addActivity(chainActive.value ? msg("log.chainApplied", { chain: chainSummary.value }) : "log.chainCleared");
        } catch (error) {
          // A failed reapply keeps the old config running; the selection must follow it back.
          selectedNode.value = previousNode;
          chain.value = previousChain;
          await reconcileConnectionError(error);
        }
      } finally {
        busy.value = false;
      }
    }

    async function updateMode() {
      const client = await bridge();
      if (!rawProfile.value) {
        await client.connection.setMode(connectionMode.value);
        return;
      }
      const wasConnected = connected.value;
      if (wasConnected) applySnapshot(await client.connection.disconnect());
      await client.connection.setMode(connectionMode.value);
      await client.profile.save(buildProfileConfig());
      if (wasConnected) applySnapshot(await client.connection.connect(connectionMode.value));
      logs.value = await client.log.read();
    }
    async function setConnectionMode(value: "system" | "tun" | "manual") {
      if (connectionMode.value === value || busy.value || tunServiceBusy.value) return;
      busy.value = true;
      const previous = connectionMode.value;
      const reconnect = connected.value;
      // The live switch between system proxy and TUN is the backend's transaction: the frontend
      // must not disconnect first and fall back to a direct connection.
      const protectedSwitch = reconnect && previous !== "manual" && value !== "manual";
      try {
        if (value === "tun") await ensureTunService(locale.value);
        if (protectedSwitch) {
          const client = await bridge();
          await client.connection.setMode(value, buildProfileConfig());
          connectionMode.value = value;
          applySnapshot(await client.connection.state());
        } else {
          connectionMode.value = value;
          await updateMode();
        }
        addActivity(
          msg("log.connectionMode", {
            mode: value === "tun" ? "TUN" : msg(value === "manual" ? "settings.manualProxy" : "common.systemProxy"),
          })
        );
      } catch (error) {
        connectionMode.value = previous;
        // The non-protected path told the backend the new mode before connecting could fail;
        // push the old mode back so the two sides agree (applySnapshot only syncs mode while
        // CONNECTED). The protected path keeps the old mode on failure by itself, and a
        // same-mode setMode there could kick off a second switch.
        if (!protectedSwitch) {
          try {
            await (await bridge()).connection.setMode(previous);
          } catch {
            /* The reconcile below reads the authoritative state anyway. */
          }
        }
        await reconcileConnectionError(error);
      } finally {
        busy.value = false;
      }
    }
    async function setRouteMode(value: "rule" | "global" | "direct") {
      if (routeMode.value === value || busy.value) return;
      busy.value = true;
      const previous = routeMode.value;
      routeMode.value = value;
      try {
        // Connected: reload in place under the handover transaction (no direct-fallback gap);
        // disconnected: the next connect picks the new mode up from the built profile.
        if (connected.value) await reapplyProfile();
        else await updateMode();
        addActivity(
          msg("log.routeMode", {
            mode: msg(value === "rule" ? "common.rule" : value === "global" ? "overview.global" : "connections.direct"),
          })
        );
      } catch (error) {
        // A preflight failure keeps the old config running; the control must follow it back.
        routeMode.value = previous;
        await reconcileConnectionError(error);
      } finally {
        busy.value = false;
      }
    }
    // Toggle a rule-set switch: persistence is handled by the watch; if already connected, reapply the config so it takes effect immediately.
    async function setRuleToggle(key: "chinaGeosite" | "adBlock", value: boolean) {
      const flag = key === "chinaGeosite" ? chinaGeosite : adBlock;
      if (flag.value === value || busy.value) return;
      busy.value = true;
      flag.value = value;
      try {
        if (connected.value) await reapplyProfile();
      } catch (error) {
        // A failed reapply keeps the old rules running; the switch must follow them back.
        flag.value = !value;
        await reconcileConnectionError(error);
      } finally {
        busy.value = false;
      }
    }

    async function selectNode(id: string) {
      if (busy.value) return;
      if (
        id === AUTOMATIC_NODE_ID
          ? !nodes.value.some(node => node.agentOnline)
          : !nodes.value.find(node => node.id === id)?.agentOnline
      ) {
        message.value = "nodes.notReady";
        return;
      }
      busy.value = true;
      const previousNode = selectedNode.value;
      const previousChain = [...chain.value];
      try {
        selectedNode.value = id;
        if (chain.value.length) chain.value = [];
        if (!(await applySelectedNode())) {
          // The old config is still the one running; the selection must follow it back.
          selectedNode.value = previousNode;
          chain.value = previousChain;
        }
      } finally {
        busy.value = false;
      }
    }

    // Lifting the kill switch is disconnecting: the user chooses to be without the tunnel.
    async function releaseGuard() {
      if (busy.value) return;
      busy.value = true;
      try {
        applySnapshot(await (await bridge()).connection.disconnect());
        dismissNotice();
      } catch (error) {
        showError(error instanceof Error ? error.message : String(error));
      } finally {
        busy.value = false;
      }
    }

    // A second toggle while a connect is in flight. The backend disconnect sets its interrupt
    // flag BEFORE waiting for the core lock, which aborts the connect's slow waits (listener,
    // egress, TUN lease) within one poll interval — this is what makes connecting cancellable.
    const cancelRequested = ref(false);
    async function cancelConnect() {
      if (cancelRequested.value) return;
      cancelRequested.value = true;
      connectionProgress.value = "status.disconnecting";
      try {
        applySnapshot(await (await bridge()).connection.disconnect());
      } catch {
        /* The cancelled connect's own error path reconciles the state. */
      }
    }

    async function toggle() {
      if (busy.value) {
        if (connectionAction.value === "connect") await cancelConnect();
        return;
      }
      if (tunServiceBusy.value) return;
      cancelRequested.value = false;
      const disconnecting = connected.value;
      if (!disconnecting) {
        failureReported = false;
      }
      busy.value = true;
      connectionAction.value = disconnecting ? "disconnect" : "connect";
      connectionProgress.value = disconnecting ? "status.disconnecting" : "startup.preparing";
      dismissNotice();
      try {
        const apiBridge = await bridge();
        if (!disconnecting) {
          // Only profile/service readiness gates connecting. Notification consent must not.
          await prepareConnection({
            prepareNotifications,
            ensureTunnel: () => (connectionMode.value === "tun" ? ensureTunService(locale.value) : Promise.resolve()),
            saveProfile: () => apiBridge.profile.save(buildProfileConfig()),
          });
          if (
            !(await resolveProxyPort({
              inspect: () => apiBridge.network.inspectProxyPort(),
              release: token => apiBridge.network.releaseProxyPort(token),
              confirm: async conflict => {
                await revealMain();
                return confirmation.request({
                  title: "confirmation.portTitle",
                  body: msg("confirmation.portBody", { port: conflict.port }),
                  confirmLabel: "confirmation.portRelease",
                  danger: true,
                  details: conflict.listeners.map(process => `${process.name} · PID ${process.pid}`),
                });
              },
            }))
          )
            return;
        }
        // Cancelled during the frontend preparation stages (before the backend connect): the
        // cancel's disconnect already ran against an idle core, so just stop here.
        if (!disconnecting && cancelRequested.value) return;
        const snapshot = disconnecting
          ? await apiBridge.connection.disconnect()
          : await apiBridge.connection.connect(connectionMode.value);
        applySnapshot(snapshot);
        addActivity(msg("log.connectionState", { state: msg(label.value) }));
        logs.value = snapshot.logs || (await apiBridge.log.read());
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        try {
          applySnapshot(await (await bridge()).connection.state());
        } catch {
          /* Keep the original connection error visible. */
        }
        // A cancelled connect is the user's own doing, not an error to toast about; the
        // cancel's disconnect snapshot already reported the final IDLE state.
        if (!cancelRequested.value && !detail.includes("connectCancelled")) {
          if (!disconnecting && !connected.value) {
            reportConnectionFailure(detail);
            message.value = detail;
          } else showError(detail);
        }
      } finally {
        connectionAction.value = null;
        connectionProgress.value = "";
        cancelRequested.value = false;
        busy.value = false;
        void refreshProxyDiagnostics();
      }
    }

    // One-time migration: older versions stored preferences in the native store; on the first upgrade, seed them into each store
    // (persistedstate then writes them to localStorage), so existing users don't lose theme / language / selection / chain settings.
    // hadStoredPrefs marks whether this is a returning user: it decides whether the first launch auto-activates the first subscription (matching the old logic).
    let hadStoredPrefs = false;
    async function migrateLegacyPreferences() {
      let migrated = false;
      try {
        const marker = await settingsStore?.get(PREFS_MIGRATED_KEY);
        migrated = marker === true || marker === "1";
      } catch {
        /* Read failure: treat as not migrated; at worst we idempotently seed again. */
      }
      if (migrated) {
        hadStoredPrefs = true;
        preferenceStoreStatus.useStore = true;
        return;
      }
      const savedPrefs = await loadStoredPreferences(
        settingsStore,
        () => readLegacyClientValue(preferencesKey),
        preferenceStoreStatus,
        () => removeLegacyClientValue(preferencesKey)
      );
      if (savedPrefs) {
        baseUrl.value = savedPrefs.baseUrl;
        email.value = savedPrefs.email;
        connectionMode.value = savedPrefs.connectionMode;
        routeMode.value = savedPrefs.routeMode;
        chinaGeosite.value = savedPrefs.chinaGeosite;
        adBlock.value = savedPrefs.adBlock;
        selectedNodes.value = savedPrefs.selectedNodes;
        chains.value = savedPrefs.chains;
        chainGroupsByProfile.value = savedPrefs.chainGroups;
        nodeSort.value = savedPrefs.nodeSort;
        probeConcurrency.value = savedPrefs.probeConcurrency;
        locale.value = savedPrefs.locale;
        theme.value = savedPrefs.theme;
        showTraySpeed.value = savedPrefs.showTraySpeed;
        activeExternalId.value = savedPrefs.activeProfileId;
      }
      hadStoredPrefs = !!savedPrefs;
      try {
        await settingsStore?.set(PREFS_MIGRATED_KEY, true);
        await settingsStore?.save();
      } catch {
        /* Failing to write the marker is not fatal; it will be retried next time (idempotent). */
      }
    }

    const bootstrap = async () => {
      trayStopped = false;
      try {
        await useCustomRulesStore().load();
      } catch (error) {
        showError(String(error));
      }
      startContextGuard();
      const apiBridge = await bridge();
      // Register the core's state/progress push channels first, each guarded, so a failure in any
      // later init step cannot leave the UI without live state updates — it would otherwise freeze
      // on a stale "connected"/intermediate phase and never reflect drops, reconnects or recovery.
      try {
        stopListen = await apiBridge.connection.onState(applySnapshot);
      } catch (error) {
        addActivity(msg("log.stateReadFailed", { error: String(error) }));
      }
      try {
        stopProgressListen = await apiBridge.connection.onProgress(stage => {
          connectionProgress.value = stage;
        });
      } catch {
        /* The progress bar is cosmetic; its listener failing must not abort bootstrap. */
      }
      void watchWindowSize().catch(() => {
        /* The window still works without size memory. */
      });
      const webviewSelection = readLegacyClientValue("airport.subscriptions");
      settingsStore = await openSettingsStore();
      try {
        await migrateLegacyPreferences();
        await loadRemembered();
        await loadNotificationPreference();
      } catch (error) {
        message.value = core.failure(error, "error.preferencesNotSaved");
      }
      // A server address specified at build time always takes precedence over the cached value.
      if (defaultServer) baseUrl.value = defaultServer;
      // The tray starts with fallback text; give it the real labels as soon as the language is known.
      void syncTray();
      // These reads don't share the preference file, so they overlap the settings chain below.
      // Settings themselves stay in order: parallel saves of that file can drop a key.
      await Promise.all([
        (async () => {
          if (!isNative) return;
          try {
            installedVersion.value = await (await import("@tauri-apps/api/app")).getVersion();
          } catch {
            /* The app version remains visible from the bundle metadata fallback. */
          }
        })(),
        (async () => {
          if (isNative) {
            try {
              autostartEnabled.value = await (await import("@tauri-apps/plugin-autostart")).isEnabled();
              autostartReady.value = true;
            } catch (error) {
              autostartError.value = String(error);
            }
          } else {
            autostartError.value = "settings.autostartDesktopOnly";
          }
        })(),
        (async () => {
          try {
            applySnapshot(await apiBridge.connection.state());
            logs.value = await apiBridge.log.read();
          } catch (error) {
            addActivity(msg("log.stateReadFailed", { error: String(error) }));
          }
        })(),
        (async () => {
          try {
            const nativeNetwork = await apiBridge.network.loadSettings();
            const chosen = await rememberStored(
              settingsStore,
              networkSettingsStoreKey,
              nativeNetwork,
              storedNetwork,
              preferenceStoreStatus
            );
            applyNetworkSettings(
              sameNetwork(chosen, nativeNetwork) ? chosen : await apiBridge.network.saveSettings(chosen)
            );
            networkLoaded.value = true;
          } catch (error) {
            networkError.value = String(error);
          }
          try {
            networkSecurity.value = await rememberStored(
              settingsStore,
              networkSecurityStoreKey,
              defaultNetworkSecurity(),
              parseNetworkSecurity,
              preferenceStoreStatus
            );
            appPolicies.value = await rememberStored(
              settingsStore,
              appPoliciesStoreKey,
              {} as Record<string, AppPolicy>,
              parseAppPolicies,
              preferenceStoreStatus
            );
          } catch (error) {
            // Fall back to the in-memory defaults; a stored-preference read failure must not abort boot.
            message.value = core.failure(error, "error.preferencesNotSaved");
          }
          try {
            const nativeList = await loadExternalSubscriptions(
              apiBridge.subscription,
              settingsStore,
              preferenceStoreStatus
            );
            const profiles = nativeList.filter(
              (item: any): item is ExternalProfile =>
                typeof item?.id === "string" &&
                typeof item?.name === "string" &&
                typeof item?.url === "string" &&
                typeof item?.raw === "string" &&
                typeof item?.updatedAt === "string"
            );
            externalProfiles.value = profiles;
            if (JSON.stringify(profiles) !== JSON.stringify(nativeList))
              await apiBridge.subscription.save(JSON.stringify(profiles));
          } catch (error) {
            message.value = msg("error.subscriptionListFailed", {
              error: String(error),
            });
          }
        })(),
      ]);
      try {
        // Migrate an existing installation with saved subscriptions once; explicit logout stays logged out.
        const restoredId = await loadActiveSubscription(settingsStore, webviewSelection, activeExternalId.value);
        const profile =
          restoredId !== null
            ? externalProfiles.value.find(item => item.id === restoredId)
            : hadStoredPrefs
              ? undefined
              : externalProfiles.value[0];
        activeExternalId.value = profile?.id ?? "";
        if (profile) {
          await activateExternal(profile);
          message.value = "subscriptions.restored";
        }
        await apiBridge.connection.setMode(connectionMode.value);
      } catch (error) {
        message.value = msg("error.restoreFailed", { error: String(error) });
      }
      try {
        await restoreSession();
      } catch (error) {
        addActivity(msg("log.stateReadFailed", { error: String(error) }));
      }
      try {
        await revealAfterBoot();
      } catch {
        /* Revealing the window on boot is best-effort. */
      }
      void refreshProxyDiagnostics();
      cacheReady = true;
      persistPreferences();
      addActivity("log.clientStarted");
      // onState / onProgress are registered at the top of bootstrap (above), so they survive any
      // failure in the init steps in between.
      if (isNative) {
        // Restoring the tunnel should not wait on tray labels or scheme registration.
        const recovery = (async () => {
          // Held across the lease wait, so a tray click cannot start a second tunnel beside recovery.
          busy.value = true;
          try {
            const { invoke } = await import("@tauri-apps/api/core");
            await restoreCrashConnection({
              requested: () => invoke<boolean>("take_crash_recovery"),
              // The lease above already set `busy`, so it must not count against eligibility here;
              // it only keeps tray/UI actions from starting a second tunnel beside recovery.
              canConnect: () => Boolean(rawProfile.value && selectedNode.value && !connected.value),
              tun: connectionMode.value === "tun",
              tunReady: async () => (await refreshTunService()).ready,
              connect: async () => {
                busy.value = true;
                try {
                  await apiBridge.profile.save(buildProfileConfig());
                  applySnapshot(await apiBridge.connection.connect(connectionMode.value));
                  addActivity(msg("log.connectionState", { state: msg(label.value) }));
                } finally {
                  busy.value = false;
                }
              },
              report: key => {
                message.value = key;
                addActivity(key);
              },
            });
          } catch (error) {
            await reconcileConnectionError(error);
          } finally {
            busy.value = false;
          }
        })();
        const shell = (async () => {
          const { listen } = await import("@tauri-apps/api/event");
          stopTrayListen = await listen<string>("tray://action", event => {
            void trayAction(event.payload);
          });
          const { getCurrent, onOpenUrl, register } = await import("@tauri-apps/plugin-deep-link");
          if (currentPlatform === "windows" || currentPlatform === "linux")
            for (const scheme of ["clashnova", "clash", "clashmeta"]) await register(scheme).catch(() => {});
          stopDeepLink = await onOpenUrl(urls => {
            void acceptDeepLinks(urls);
          });
          void acceptDeepLinks(await getCurrent());
          await syncTray();
        })();
        await Promise.all([recovery, shell]);
        await useUpdateStore().start();
        useCustomRulesStore().start();
      }
    };

    const teardown = () => {
      stopTraySync();
      useUpdateStore().stop();
      useCustomRulesStore().stop();
      windowStore.teardown();
      logsStore.teardown();
      dismissNotice();
      ui.teardown();
      probe.teardown();
      stopListen?.();
      stopProgressListen?.();
      stopTrayListen?.();
      stopDeepLink?.();
    };

    return {
      routeMode,
      chinaGeosite,
      adBlock,
      // Returned so persistedstate can persist them; the aggregate facade does not forward them (components don't use them directly).
      selectedNodes,
      chains,
      chainGroupsByProfile,
      bridge,
      applySnapshot,
      persistSetting,
      cachedNode,
      cachedChain,
      cachedChainGroups,
      dropSelectedNode,
      persistPreferences,
      withPersistSuspended,
      applyChain,
      buildProfileConfig,
      commitCustomRuleSets,
      reconcileConnectionError,
      commitChain,
      setConnectionMode,
      setRouteMode,
      setRuleToggle,
      selectNode,
      releaseGuard,
      toggle,
      cancelRequested,
      bootstrap,
      teardown,
    };
  },
  {
    persist: {
      key: "airport.connection",
      pick: ["routeMode", "chinaGeosite", "adBlock", "selectedNodes", "chains", "chainGroupsByProfile"],
    },
  }
);
