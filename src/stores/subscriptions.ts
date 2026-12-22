import { canEditTls, effectiveProfile, type TlsOptions } from "../lib/node-tls";
import { openDialog } from "../lib/dialog-focus";
import { defineStore, storeToRefs } from "pinia";
import { ref, computed, watch, nextTick, onScopeDispose, type Ref } from "vue";
import { type SubscriptionDownload, parseSubscriptionUsage } from "../lib/subscription-info";
import { type ExternalProfile, type ActiveSubscription } from "../types";
import { msg, type Text } from "../i18n";
import { confirmation } from "../lib/confirmation";
import { providerRefreshInterval } from "../lib/clash-providers";
import { prepareSubscription } from "../lib/subscription-nodes";
import { normalizeSubscription } from "../lib/subscription-normalize";
import { notifications } from "../lib/notifications";
import { parseSingBoxProfile } from "../lib/profiles";
import { openSettingsStore } from "../lib/settings-store";
import { saveActiveSubscription } from "../lib/subscriptions-store";
import { AUTOMATIC_NODE_ID, outboundTag, preferredNode } from "../lib/automatic-selection";
import { parseDeepLink, redeemedSubscription } from "../lib/deep-link";
import { useCoreStore } from "./core";
import { useI18nStore } from "./i18n";
import { useAccountStore } from "./account";
import { useNodesStore } from "./nodes";
import { useChainStore } from "./chain";
import { useProbeStore } from "./probe";
import { useLogsStore } from "./logs";
import { useWindowStore } from "./window";
import { useUiStore } from "./ui";
import { useConnectionStore } from "./connection";

// Types moved to ../types/subscription; re-exported here for compatibility with older references that import the type from the store.
export type { ExternalProfile };

// subscriptions: core subscription/profile data plus CRUD, import, switching, dialogs, etc.
export const useSubscriptionsStore = defineStore(
  "subscriptions",
  () => {
    const externalProfiles = ref<ExternalProfile[]>([]);
    const activeExternalId = ref("");
    const newProfileName = ref("");
    const newProfileUrl = ref("");
    // Auto-update period (hours) chosen in the add dialog; 0 = off.
    const newProfileAutoUpdateHours = ref(0);
    const selectedFile = ref<File | null>(null);
    const subUrl = ref("");
    const rawProfile = ref("");
    const profileKind = ref<"airport" | "external">("airport");
    const profileError = ref<Text>("");
    const importError = ref<Text>("");
    const importRequest = ref<{ code: string } | { url: string; name: string } | null>(null);
    const profileDialog = ref<HTMLDialogElement | null>(null);
    const importDialog = ref<HTMLDialogElement | null>(null);
    const profileNameInput = ref<HTMLInputElement | null>(null);
    const activeSub = ref<ActiveSubscription | null>(null);
    const currentExternal = computed(() => externalProfiles.value.find(item => item.id === activeExternalId.value));
    // On a clash:// import, show the subscription host so the user can clearly see what they're confirming.
    const importTarget = computed(() => {
      const request = importRequest.value;
      if (!request || !("url" in request)) return null;
      let host = request.url;
      try {
        host = new URL(request.url).host;
      } catch {
        /* fall back to the raw address */
      }
      return { name: request.name, host };
    });
    const profileLabel = computed(() =>
      profileKind.value === "external"
        ? currentExternal.value?.name || "subscriptions.generic"
        : activeSub.value?.planName || "overview.noActiveSubscription"
    );

    let lastValidated: string | undefined;
    function reportSkipped(reasons: Map<string, string>, notify: boolean) {
      const entries = [...reasons].map(([name, reason]) => {
        const label = name.includes("://") ? "…" : name.replace(/[\r\n\t]/g, " ").slice(0, 80);
        return label + " (" + reason + ")";
      });
      for (let i = 0; i < entries.length; i += 12) {
        const batch = entries.slice(i, i + 12);
        useLogsStore().addActivity(
          msg("subscriptions.skippedNodes", { count: batch.length, names: batch.join("、") }),
          "WARN"
        );
      }
      if (notify && entries.length) {
        const names = entries.slice(0, 3).join("、") + (entries.length > 3 ? "…" : "");
        const notice = msg("subscriptions.skippedNodes", { count: entries.length, names });
        void notifications.show({ body: useI18nStore().tx(notice), kind: "info", native: false });
      }
    }

    async function normalizeExternalRaw(raw: string, force = true): Promise<string> {
      const { bridge } = useConnectionStore();
      const normalized = await normalizeSubscription(
        raw,
        async text => (await bridge()).subscription.convert(text),
        (_, reasons) => reportSkipped(reasons, force),
        async request =>
          (await bridge()).subscription.fetchProvider(
            request.url,
            request.headers,
            request.interval,
            force,
            request.format,
            request.behavior,
            request.sizeLimit
          ),
        async text => (await bridge()).subscription.validate(text)
      );
      lastValidated = normalized;
      return normalized;
    }

    let providerTimer: ReturnType<typeof setTimeout> | undefined;
    let providerStopped = false;
    function scheduleProviders() {
      clearTimeout(providerTimer);
      if (providerStopped) return;
      const source = currentExternal.value?.providerAutoUpdate === false ? undefined : currentExternal.value?.sourceRaw;
      const delay = source ? providerRefreshInterval(source) : 0;
      if (delay) providerTimer = setTimeout(refreshProviders, Math.max(1000, delay));
    }
    async function refreshProviders() {
      const profile = currentExternal.value;
      const core = useCoreStore();
      if (
        !profile?.sourceRaw ||
        profile.providerAutoUpdate === false ||
        core.busy ||
        profileKind.value !== "external"
      ) {
        scheduleProviders();
        return;
      }
      try {
        // The download/convert runs WITHOUT the global busy lock: it takes as long as the
        // subscription server needs, and holding `busy` would silently freeze the connect
        // button and tray for that whole time.
        const raw = await normalizeExternalRaw(profile.sourceRaw, false);
        // A quit, subscription removal or switch during the download must not be overridden
        // by this late result.
        if (providerStopped || currentExternal.value !== profile || raw === profile.raw) return;
        // Re-check after the download: a user action may be in flight now; skip this round
        // rather than restarting the tunnel under it.
        if (core.busy) return;
        core.busy = true;
        try {
          const updated = { ...profile, raw, updatedAt: new Date().toISOString() };
          const profiles = externalProfiles.value.map(item => (item.id === profile.id ? updated : item));
          await persistExternal(profiles);
          externalProfiles.value = profiles;
          // Only reload when the content actually changed; an unchanged periodic check never
          // restarts the proxy (the `raw === profile.raw` return above).
          await activateExternal(updated, true);
        } finally {
          core.busy = false;
        }
      } catch (error) {
        useLogsStore().addActivity(error instanceof Error ? error.message : String(error));
      } finally {
        scheduleProviders();
      }
    }
    watch(() => currentExternal.value, scheduleProviders);

    // ——— Scheduled subscription updates ———
    // Auto-refresh each URL subscription on its own period (`autoUpdateHours`; 0/absent = off),
    // chosen in the add/edit dialog. Profiles whose nodes/rules were hand-edited
    // (providerAutoUpdate === false) are left alone until the next manual refresh restores the
    // flag: an automatic re-download would silently destroy those edits.
    let autoUpdateTimer: ReturnType<typeof setTimeout> | undefined;
    let autoUpdating = false;
    const autoUpdateInterval = (profile: ExternalProfile) =>
      Number.isFinite(profile.autoUpdateHours) && profile.autoUpdateHours! > 0
        ? profile.autoUpdateHours! * 3_600_000
        : 0;
    const autoUpdatable = (profile: ExternalProfile) =>
      Boolean(profile.url) && profile.providerAutoUpdate !== false && autoUpdateInterval(profile) > 0;
    const dueAt = (profile: ExternalProfile) => {
      const at = Date.parse(profile.updatedAt ?? "");
      return Number.isFinite(at) ? at + autoUpdateInterval(profile) : 0;
    };
    function scheduleAutoUpdate() {
      clearTimeout(autoUpdateTimer);
      if (providerStopped) return;
      const next = Math.min(...externalProfiles.value.filter(autoUpdatable).map(dueAt));
      if (!Number.isFinite(next)) return;
      // At least a minute out: overdue profiles on startup wait until the app has settled,
      // and a skipped round (busy, fetch failure) retries without spinning a hot loop.
      autoUpdateTimer = setTimeout(runAutoUpdate, Math.max(60_000, next - Date.now()));
    }
    async function runAutoUpdate() {
      if (autoUpdating) return;
      autoUpdating = true;
      const core = useCoreStore();
      const { addActivity } = useLogsStore();
      try {
        const due = externalProfiles.value.filter(profile => autoUpdatable(profile) && dueAt(profile) <= Date.now());
        for (const profile of due) {
          if (providerStopped) return;
          try {
            const { bridge } = useConnectionStore();
            // Download and convert WITHOUT the global busy lock (same as the provider
            // refresh above): holding `busy` for a slow subscription server would freeze
            // the connect button and tray for the whole download.
            const downloaded = await (await bridge()).subscription.fetchDetails(profile.url);
            const raw = await normalizeExternalRaw(downloaded.raw, false);
            const current = externalProfiles.value.find(item => item.id === profile.id);
            // Removed, edited or refreshed while the download ran: this result is stale.
            if (providerStopped || !current || current.updatedAt !== profile.updatedAt) continue;
            const updated = {
              ...current,
              raw,
              sourceRaw: downloaded.raw,
              providerAutoUpdate: true,
              usage: parseSubscriptionUsage(downloaded.userinfo),
              updatedAt: new Date().toISOString(),
            };
            const needsReload =
              raw !== current.raw && profileKind.value === "external" && activeExternalId.value === current.id;
            if (needsReload) {
              // A user action may be in flight now; leave the profile due and retry next round
              // rather than restarting the tunnel under it.
              if (core.busy) continue;
              core.busy = true;
              try {
                await replaceExternal(updated);
                await activateExternal(updated, true);
              } finally {
                core.busy = false;
              }
            } else {
              await replaceExternal(updated);
            }
            addActivity(msg("log.subscriptionAutoUpdated", { name: updated.name }));
          } catch (error) {
            addActivity(msg("log.subscriptionAutoUpdateFailed", { name: profile.name, error: String(error) }));
          }
        }
      } finally {
        autoUpdating = false;
        scheduleAutoUpdate();
      }
    }
    async function replaceExternal(updated: ExternalProfile) {
      const profiles = externalProfiles.value.map(item => (item.id === updated.id ? updated : item));
      await persistExternal(profiles);
      externalProfiles.value = profiles;
    }
    watch(externalProfiles, scheduleAutoUpdate, { immediate: true });

    onScopeDispose(() => {
      providerStopped = true;
      clearTimeout(providerTimer);
      clearTimeout(autoUpdateTimer);
    });

    async function persistExternal(profiles = externalProfiles.value) {
      const { bridge } = useConnectionStore();
      const client = await bridge();
      // 刷新可能改变节点的 TLS 版本或指纹。合并本地设置后先校验，再替换磁盘副本。
      const previous = new Map(externalProfiles.value.map(p => [p.id, p.raw]));
      for (const profile of profiles) {
        if (!profile.tlsOverrides || profile.raw === previous.get(profile.id)) continue;
        const effective = effectiveProfile(profile.raw, profile.tlsOverrides);
        if (effective !== profile.raw) await client.subscription.validate(effective);
      }
      await client.subscription.save(JSON.stringify(profiles));
    }

    async function persistActiveProfile(id: string) {
      await saveActiveSubscription(await openSettingsStore(), id);
    }

    async function activateExternal(profile: ExternalProfile, resume = false) {
      const connection = useConnectionStore();
      const { bridge, applySnapshot, buildProfileConfig, cachedNode, cachedChain, cachedChainGroups } = connection;
      const core = useCoreStore();
      const { connected, message } = storeToRefs(core);
      const { localMode } = storeToRefs(useAccountStore());
      const { nodes, selectedNode, latencies, coldLatencies, warmedLatencies } = storeToRefs(useNodesStore());
      const { chain, chainGroups } = storeToRefs(useChainStore());
      const probe = useProbeStore();
      const { probeStates, probeSummary, probeErrors } = storeToRefs(probe);
      const { cancelProbes } = probe;
      const { addActivity } = useLogsStore();
      const client = await bridge();
      let runtime = profile.raw;
      // 升级后旧缓存可能含当前内核不支持的节点。先验证再断开现有连接，不改写源文件。
      if (runtime !== lastValidated) {
        const skipped = new Map<string, string>();
        const cleaned = await prepareSubscription(JSON.parse(runtime), skipped, text =>
          client.subscription.validate(text)
        );
        if (skipped.size) {
          reportSkipped(skipped, false);
          runtime = cleaned;
        }
        lastValidated = runtime;
      }
      const effective = effectiveProfile(runtime, profile.tlsOverrides);
      const parsed = parseSingBoxProfile(effective);
      const wasConnected = connected.value;
      const mode = core.connectionMode;
      if (wasConnected) applySnapshot(await client.connection.disconnect());
      localMode.value = true;
      profileKind.value = "external";
      activeExternalId.value = profile.id;
      rawProfile.value = effective;
      subUrl.value = profile.url;
      activeSub.value = null;
      nodes.value = parsed.nodes;
      selectedNode.value = preferredNode(parsed.config, cachedNode(parsed.nodes, false), parsed.nodes);
      chain.value = cachedChain(parsed.nodes);
      chainGroups.value = cachedChainGroups();
      latencies.value = {};
      // Node ids can collide across subscriptions: stale cold-latency/error tooltips from the
      // previous profile must not survive the switch.
      coldLatencies.value = {};
      warmedLatencies.value = {};
      probeErrors.value = {};
      probeStates.value = {};
      probeSummary.value = "";
      cancelProbes();
      await client.profile.save(buildProfileConfig());
      // Which one is enabled is remembered only after the config has reached the disk, so a
      // restart does not depend on the WebView's storage directory.
      await persistActiveProfile(profile.id);
      if (resume && wasConnected) applySnapshot(await client.connection.connect(mode));
      message.value = msg("subscriptions.nowUsing", { name: profile.name });
      addActivity(msg("log.subscriptionSwitched", { name: profile.name }));
    }

    async function saveNodeTls(id: string, tag: string, options: TlsOptions) {
      const profile = currentExternal.value;
      const core = useCoreStore();
      if (!profile || profile.id !== id || profileKind.value !== "external") throw new Error("error.subscriptionGone");
      if (core.busy || useProbeStore().testing) throw new Error("native.connectionBusy");
      if (!JSON.parse(profile.raw).outbounds.some((n: any) => n.tag === tag && canEditTls(n)))
        throw new Error("error.subscriptionGone");
      core.busy = true;
      try {
        const tlsOverrides = { ...profile.tlsOverrides, [tag]: options };
        if (!Object.values(options).some(Boolean)) delete tlsOverrides[tag];
        const effective = effectiveProfile(profile.raw, tlsOverrides);
        const client = await useConnectionStore().bridge();
        await client.subscription.validate(effective);
        if (currentExternal.value !== profile) throw new Error("error.subscriptionGone");
        const profiles = externalProfiles.value.map(item => (item.id === id ? { ...item, tlsOverrides } : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        // 不为调整 TLS 主动断开现有隧道；独立测速和下次连接读取同一份配置。
        rawProfile.value = effective;
        const nodes = useNodesStore();
        delete nodes.latencies[tag];
        delete nodes.coldLatencies[tag];
        delete nodes.warmedLatencies[tag];
        const probe = useProbeStore();
        if (probe.probeErrors) delete probe.probeErrors[tag];
        if (probe.probeStates) delete probe.probeStates[tag];
      } finally {
        core.busy = false;
      }
    }

    async function selectProfile(profile: ExternalProfile) {
      const { busy, message } = storeToRefs(useCoreStore());
      const { connected } = storeToRefs(useCoreStore());
      if (busy.value) return;
      busy.value = true;
      try {
        if (
          connected.value &&
          !(await confirmation.request({
            title: "confirmation.switchTitle",
            body: msg("confirmation.switchBody", { name: profile.name }),
            confirmLabel: "subscriptions.useSubscription",
          }))
        )
          return;
        await activateExternal(profile);
      } catch (error) {
        message.value = msg("error.subscriptionSwitchFailed", {
          error: String(error),
        });
      } finally {
        busy.value = false;
      }
    }
    function resetProfileDialog() {
      newProfileName.value = "";
      newProfileUrl.value = "";
      newProfileAutoUpdateHours.value = 0;
      selectedFile.value = null;
      profileError.value = "";
      profileDialog.value?.querySelector("form")?.reset();
    }
    async function openProfileDialog() {
      profileError.value = "";
      openDialog(profileDialog.value);
      await nextTick();
      profileNameInput.value?.focus();
    }
    function closeProfileDialog() {
      const { busy } = storeToRefs(useCoreStore());
      if (!busy.value) profileDialog.value?.close();
    }

    async function acceptDeepLinks(urls: string[] | null) {
      const { showError } = useCoreStore();
      const { revealMain } = useWindowStore();
      const { tab } = storeToRefs(useUiStore());
      if (!urls?.length) return;
      await revealMain();
      for (const raw of urls) {
        const link = parseDeepLink(raw);
        if (!link) continue;
        if (link.kind === "nodes" || link.kind === "settings") tab.value = link.kind;
        else if (link.kind === "connect") tab.value = "connections";
        else if (link.kind === "rejected") showError("deepLink.rejected");
        else if (link.kind === "import") {
          importError.value = "";
          tab.value = "sub";
          importRequest.value = { code: link.code };
        } else if (link.kind === "importUrl") {
          importError.value = "";
          tab.value = "sub";
          importRequest.value = { url: link.url, name: link.name };
        }
      }
    }

    function dismissImport() {
      const { busy } = storeToRefs(useCoreStore());
      if (busy.value) return;
      importRequest.value = null;
      importError.value = "";
    }

    async function confirmImport() {
      const { busy } = storeToRefs(useCoreStore());
      const { showError } = useCoreStore();
      const { t } = useI18nStore();
      const { baseUrl, api } = useAccountStore();
      const request = importRequest.value;
      if (!request || busy.value) return;
      if (!("url" in request) && !baseUrl) {
        importError.value = "error.noServer";
        return;
      }
      importError.value = "";
      try {
        if ("url" in request) {
          // The clash:// link carries the address directly; no code to redeem.
          newProfileName.value = request.name || t("deepLink.importedName");
          newProfileUrl.value = request.url;
        } else {
          busy.value = true;
          const redeemed = redeemedSubscription(
            await api("/api/v1/app/subscription-import-codes/redeem", {
              method: "POST",
              body: JSON.stringify({ code: request.code }),
            })
          );
          busy.value = false;
          if (!redeemed) throw new Error("deepLink.importFailed");
          newProfileName.value = redeemed.name || t("deepLink.importedName");
          newProfileUrl.value = redeemed.url;
        }
        selectedFile.value = null;
        await addExternal();
        if (profileError.value) {
          newProfileName.value = "";
          newProfileUrl.value = "";
          showError("deepLink.importFailed");
        }
      } catch {
        showError("deepLink.importFailed");
      } finally {
        busy.value = false;
        importRequest.value = null;
      }
    }

    async function addExternal() {
      const { t } = useI18nStore();
      const connection = useConnectionStore();
      const { bridge } = connection;
      const core = useCoreStore();
      const { busy, connected } = storeToRefs(core);
      const { tab } = storeToRefs(useUiStore());
      if (busy.value) return;
      let name = newProfileName.value.trim();
      let url = newProfileUrl.value.trim();
      // A pasted one-click import link and one the system hands us share the same parser, and
      // only the subscription address it yields is saved.
      if (!selectedFile.value && /^(clash|clashmeta):/i.test(url)) {
        const link = parseDeepLink(url);
        if (link?.kind !== "importUrl") {
          profileError.value = "deepLink.rejected";
          return;
        }
        url = link.url;
        name ||= link.name || t("deepLink.importedName");
      }
      if (!name || (!url && !selectedFile.value)) {
        profileError.value = "subscriptions.formIncomplete";
        return;
      }
      busy.value = true;
      profileError.value = "";
      try {
        // Deep-link imports already have their own explicit confirmation dialog.
        if (
          connected.value &&
          !importRequest.value &&
          !(await confirmation.request({
            title: "confirmation.switchTitle",
            body: msg("confirmation.switchBody", { name }),
            confirmLabel: "app.importUse",
          }))
        )
          return;
        const downloaded: SubscriptionDownload = selectedFile.value
          ? { raw: await selectedFile.value.text(), userinfo: null }
          : await (await bridge()).subscription.fetchDetails(url);
        const raw = await normalizeExternalRaw(downloaded.raw);
        const profile = {
          id: crypto.randomUUID(),
          name,
          url: selectedFile.value ? "" : url,
          raw,
          sourceRaw: downloaded.raw,
          providerAutoUpdate: true,
          autoUpdateHours: selectedFile.value ? 0 : newProfileAutoUpdateHours.value,
          updatedAt: new Date().toISOString(),
          usage: parseSubscriptionUsage(downloaded.userinfo),
        };
        const profiles = [...externalProfiles.value, profile];
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        newProfileName.value = "";
        newProfileUrl.value = "";
        newProfileAutoUpdateHours.value = 0;
        selectedFile.value = null;
        await activateExternal(profile);
        profileDialog.value?.close();
        tab.value = "sub";
      } catch (error) {
        profileError.value = error instanceof Error ? error.message : String(error);
      } finally {
        busy.value = false;
      }
    }

    function chooseFile(event: Event) {
      selectedFile.value = (event.target as HTMLInputElement).files?.[0] ?? null;
    }

    async function refreshExternal(profile: ExternalProfile) {
      const { bridge } = useConnectionStore();
      const core = useCoreStore();
      const { busy, connected, message } = storeToRefs(core);
      if ((!profile.url && !profile.sourceRaw) || busy.value) return;
      busy.value = true;
      try {
        if (
          connected.value &&
          activeExternalId.value === profile.id &&
          !(await confirmation.request({
            title: "confirmation.refreshTitle",
            body: "confirmation.refreshBody",
            confirmLabel: "subscriptions.updateSubscription",
          }))
        )
          return;
        const downloaded: SubscriptionDownload = profile.url
          ? await (await bridge()).subscription.fetchDetails(profile.url)
          : { raw: profile.sourceRaw!, userinfo: null };
        const raw = await normalizeExternalRaw(downloaded.raw);
        const updated = {
          ...profile,
          raw,
          sourceRaw: downloaded.raw,
          providerAutoUpdate: true,
          usage: profile.url ? parseSubscriptionUsage(downloaded.userinfo) : profile.usage,
          updatedAt: new Date().toISOString(),
        };
        const profiles = externalProfiles.value.map(item => (item.id === profile.id ? updated : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        if (activeExternalId.value === profile.id) await activateExternal(updated, true);
        message.value =
          downloaded.metadataSupported === false
            ? "subscriptions.updatedRestartForUsage"
            : msg("subscriptions.updatedNamed", { name: profile.name });
      } catch (error) {
        message.value = error instanceof Error ? error.message : String(error);
      } finally {
        busy.value = false;
      }
    }

    async function removeExternal(profile: ExternalProfile) {
      const connection = useConnectionStore();
      const { bridge, applySnapshot, dropSelectedNode } = connection;
      const core = useCoreStore();
      const { busy, connected, message } = storeToRefs(core);
      const { t } = useI18nStore();
      const { nodes, selectedNode } = storeToRefs(useNodesStore());
      const { chain, chainGroups } = storeToRefs(useChainStore());
      const probe = useProbeStore();
      const { probeStates } = storeToRefs(probe);
      const { cancelProbes } = probe;
      if (busy.value) return;
      busy.value = true;
      try {
        if (
          !(await confirmation.request({
            title: "confirmation.removeTitle",
            body: msg("confirmation.removeBody", { name: profile.name }),
            confirmLabel: "subscriptions.removeSubscription",
            danger: true,
            details: activeExternalId.value === profile.id ? ["confirmation.activeSubscription"] : [],
          }))
        )
          return;
        const client = await bridge();
        // Suspended: clearing selection/chain here happens under the NEXT profile's cache key
        // (profileKind flips to "airport"), and persisting it would wipe that profile's saved
        // chain and chain-group presets.
        await connection.withPersistSuspended(async () => {
          if (activeExternalId.value === profile.id) {
            if (connected.value) applySnapshot(await client.connection.disconnect());
            await client.profile.clear();
            cancelProbes();
            probeStates.value = {};
            await persistActiveProfile("");
            activeExternalId.value = "";
            rawProfile.value = "";
            nodes.value = [];
            selectedNode.value = "";
            chain.value = [];
            chainGroups.value = [];
            profileKind.value = "airport";
          }
          const remaining = externalProfiles.value.filter(item => item.id !== profile.id);
          await client.subscription.save(JSON.stringify(remaining));
          externalProfiles.value = remaining;
          dropSelectedNode(profile.id);
        });
      } catch (error) {
        message.value = t("error.subscriptionRemoveFailed", {
          error: String(error),
        });
      } finally {
        busy.value = false;
      }
    }

    // The text as edited keeps its whitespace, comments and formatting. Once it validates, the
    // source file and the generated running config are both saved.
    async function saveExternalEdit(id: string, edited: string) {
      const { busy } = storeToRefs(useCoreStore());
      if (busy.value) throw new Error("native.connectionBusy");
      const profile = externalProfiles.value.find(item => item.id === id);
      if (!profile) throw new Error("error.subscriptionGone");
      busy.value = true;
      try {
        const raw = await normalizeExternalRaw(edited);
        const updated = {
          ...profile,
          sourceRaw: edited,
          providerAutoUpdate: true,
          raw,
          updatedAt: new Date().toISOString(),
        };
        const profiles = externalProfiles.value.map(item => (item.id === id ? updated : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        if (activeExternalId.value === id) await activateExternal(updated, true);
      } finally {
        busy.value = false;
      }
    }

    // Edit subscription info: rename, change source and set the auto-update period. When the source URL changes and is non-empty, re-fetch the subscription and validate/replace the nodes; renaming or re-timing alone only updates metadata.
    async function saveExternalInfo(id: string, name: string, url: string, autoUpdateHours?: number) {
      const { bridge } = useConnectionStore();
      const { busy } = storeToRefs(useCoreStore());
      if (busy.value) throw new Error("native.connectionBusy");
      const profile = externalProfiles.value.find(item => item.id === id);
      if (!profile) throw new Error("error.subscriptionGone");
      const nextName = name.trim();
      const nextUrl = url.trim();
      if (!nextName) throw new Error("subscriptions.formIncomplete");
      busy.value = true;
      try {
        let { raw, usage, updatedAt, sourceRaw } = profile;
        if (nextUrl && nextUrl !== profile.url) {
          const downloaded = await (await bridge()).subscription.fetchDetails(nextUrl);
          raw = await normalizeExternalRaw(downloaded.raw);
          sourceRaw = downloaded.raw;
          usage = parseSubscriptionUsage(downloaded.userinfo);
          updatedAt = new Date().toISOString();
        }
        const updated = {
          ...profile,
          name: nextName,
          url: nextUrl,
          tlsOverrides: nextUrl === profile.url ? profile.tlsOverrides : undefined,
          raw,
          sourceRaw,
          providerAutoUpdate: nextUrl !== profile.url ? true : profile.providerAutoUpdate,
          autoUpdateHours:
            Number.isFinite(autoUpdateHours) && autoUpdateHours! >= 0 ? autoUpdateHours : profile.autoUpdateHours,
          usage,
          updatedAt,
        };
        const profiles = externalProfiles.value.map(item => (item.id === id ? updated : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        if (activeExternalId.value === id) {
          if (raw !== profile.raw) await activateExternal(updated, true);
          else if (nextUrl !== profile.url) {
            subUrl.value = nextUrl;
            rawProfile.value = raw;
          }
        }
      } finally {
        busy.value = false;
      }
    }

    // Edit nodes: keptTags = tags of nodes to keep (those left after deletions in the list); add = pasted URI/Base64 text (converted into nodes and appended).
    async function saveExternalNodes(id: string, keptTags: string[], add: string) {
      const { busy } = storeToRefs(useCoreStore());
      if (busy.value) throw new Error("native.connectionBusy");
      const profile = externalProfiles.value.find(item => item.id === id);
      if (!profile) throw new Error("error.subscriptionGone");
      busy.value = true;
      try {
        const isNode = (o: any) =>
          o && typeof o === "object" && typeof o.server === "string" && o.server && Number.isInteger(o.server_port);
        let added: unknown[] = [];
        const text = add.trim();
        if (text) {
          const converted = JSON.parse(await normalizeExternalRaw(text));
          added = Array.isArray(converted?.outbounds) ? converted.outbounds.filter(isNode) : [];
          if (!added.length) throw new Error("error.noNodesAdded");
        }
        const config = JSON.parse(profile.raw);
        const outbounds: any[] = Array.isArray(config.outbounds) ? config.outbounds : [];
        const kept = outbounds.filter(o => isNode(o) && keptTags.includes(o.tag));
        const others = outbounds.filter(o => !isNode(o));
        config.outbounds = [...kept, ...added, ...others];
        const raw = await normalizeExternalRaw(JSON.stringify(config));
        const updated = { ...profile, raw, providerAutoUpdate: false, updatedAt: new Date().toISOString() };
        const profiles = externalProfiles.value.map(item => (item.id === id ? updated : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        if (activeExternalId.value === id) await activateExternal(updated, true);
      } finally {
        busy.value = false;
      }
    }

    // Edit rules: text is the JSON array for this subscription's own route.rules. Only route.rules is replaced; the rest of the config is left untouched.
    async function saveExternalRules(id: string, text: string) {
      const { busy } = storeToRefs(useCoreStore());
      if (busy.value) throw new Error("native.connectionBusy");
      const profile = externalProfiles.value.find(item => item.id === id);
      if (!profile) throw new Error("error.subscriptionGone");
      let rules: unknown;
      try {
        rules = JSON.parse(text);
      } catch {
        throw new Error("error.rulesNotJson");
      }
      if (!Array.isArray(rules)) throw new Error("error.rulesNotArray");
      busy.value = true;
      try {
        const config = JSON.parse(profile.raw);
        config.route = config.route && typeof config.route === "object" ? config.route : {};
        config.route.rules = rules;
        const raw = await normalizeExternalRaw(JSON.stringify(config));
        const updated = { ...profile, raw, providerAutoUpdate: false, updatedAt: new Date().toISOString() };
        const profiles = externalProfiles.value.map(item => (item.id === id ? updated : item));
        await persistExternal(profiles);
        externalProfiles.value = profiles;
        if (activeExternalId.value === id) await activateExternal(updated, true);
      } finally {
        busy.value = false;
      }
    }

    async function importSub() {
      const connection = useConnectionStore();
      const { bridge, buildProfileConfig } = connection;
      const core = useCoreStore();
      const { busy, message } = storeToRefs(core);
      const { failure } = core;
      const { logs } = storeToRefs(useLogsStore());
      const { addActivity } = useLogsStore();
      if (!subUrl.value) return;
      busy.value = true;
      try {
        const client = await bridge();
        const raw = await client.subscription.fetch(subUrl.value);
        const skipped = new Map<string, string>();
        const checked = await prepareSubscription(JSON.parse(raw), skipped, text => client.subscription.validate(text));
        if (skipped.size) {
          const tags = new Set(parseSingBoxProfile(checked).nodes.map(n => n.id));
          const { nodes, selectedNode } = storeToRefs(useNodesStore());
          nodes.value = nodes.value.filter(n => tags.has(outboundTag(n.id, false)));
          selectedNode.value = connection.cachedNode(nodes.value);
          reportSkipped(skipped, true);
        }
        rawProfile.value = checked;
        await (await bridge()).profile.save(buildProfileConfig());
        message.value = "subscriptions.imported";
        addActivity("log.subscriptionImported");
        logs.value = await (await bridge()).log.read();
      } catch (error) {
        message.value = failure(error, "error.importFailed");
      } finally {
        busy.value = false;
      }
    }

    async function copySubscription() {
      const { message } = storeToRefs(useCoreStore());
      const url = subUrl.value;
      if (
        !url ||
        !(await confirmation.request({
          title: "confirmation.exposeTitle",
          body: "confirmation.exposeBody",
          confirmLabel: "subscriptions.copySubscriptionUrl",
        }))
      )
        return;
      if (subUrl.value !== url) return;
      try {
        await navigator.clipboard.writeText(url);
        message.value = "subscriptions.urlCopied";
      } catch {
        message.value = "error.copyFailed";
      }
    }

    watch(importRequest, async value => {
      await nextTick();
      const dialog = importDialog.value;
      if (!dialog) return;
      if (value) {
        openDialog(dialog);
      } else if (dialog.open) dialog.close();
    });

    // --- Cross-device sync over the LAN ---
    // Collects this machine's own subscriptions and its current selection into one payload, in the
    // shared cross-device schema.
    function buildLanSyncPayload(): string {
      const { selectedNode } = storeToRefs(useNodesStore());
      const { chain } = storeToRefs(useChainStore());
      const active = externalProfiles.value.find(item => item.id === activeExternalId.value);
      return JSON.stringify({
        v: 1,
        subs: externalProfiles.value.map(p => ({ name: p.name, url: p.url, content: p.raw })),
        sel: {
          activeUrl: active?.url || null,
          activeName: active?.name || null,
          node: selectedNode.value || null,
          chain: [...(chain.value ?? [])],
        },
      });
    }

    // Apply a received payload: merge subscriptions by url (name when there is no url), then
    // apply the sender's selection best-effort. Returns the number of merged entries.
    // Serialized through `busy` so the multi-step fetch/convert/activate sequence cannot race a
    // concurrent connect or profile switch.
    async function applyLanSyncPayload(payload: string): Promise<number> {
      const data = JSON.parse(payload);
      if (!data || data.v !== 1 || !Array.isArray(data.subs)) {
        throw new Error("lan.syncBadPayload");
      }
      const core = useCoreStore();
      const { busy, connected } = storeToRefs(core);
      if (busy.value) throw new Error("native.connectionBusy");
      busy.value = true;
      try {
        return await applyLanSyncPayloadLocked(data, connected);
      } finally {
        busy.value = false;
      }
    }
    async function applyLanSyncPayloadLocked(data: any, connected: Ref<boolean>): Promise<number> {
      const keyOf = (s: { url?: string; name?: string }) =>
        s.url && s.url.length ? `u:${s.url}` : `n:${s.name ?? ""}`;
      const byKey = new Map(externalProfiles.value.map(p => [keyOf(p), { ...p }]));
      let count = 0;
      for (const s of data.subs) {
        if (!s || typeof s.content !== "string" || !s.content) continue;
        let raw: string;
        try {
          raw = await normalizeExternalRaw(s.content);
        } catch {
          continue; // skip a subscription that cannot be parsed or converted
        }
        const existing = byKey.get(keyOf(s));
        if (existing) {
          existing.name = s.name || existing.name;
          existing.raw = raw;
          existing.sourceRaw = s.content;
          existing.updatedAt = new Date().toISOString();
        } else {
          byKey.set(keyOf(s), {
            id: crypto.randomUUID(),
            name: s.name || s.url || "sub",
            url: s.url || "",
            raw,
            sourceRaw: s.content,
            updatedAt: new Date().toISOString(),
          });
        }
        count++;
      }
      const merged = [...byKey.values()];
      await persistExternal(merged);
      externalProfiles.value = merged;

      // Applying the selection: activate the subscription, then overwrite the selected node and
      // chain from the payload. Best-effort, and a failure leaves the subscriptions already synced
      // alone.
      const sel = data.sel ?? {};
      const active =
        (sel.activeUrl && merged.find(p => p.url === sel.activeUrl)) ||
        (sel.activeName && merged.find(p => p.name === sel.activeName)) ||
        null;
      if (active) {
        // activateExternal disconnects a running tunnel to swap the profile; remember that so
        // the sync can bring the connection back up instead of silently leaving the user offline.
        const wasConnected = connected.value;
        await activateExternal(active);
        try {
          const { nodes, selectedNode } = storeToRefs(useNodesStore());
          const { chain } = storeToRefs(useChainStore());
          const ids = new Set(nodes.value.map(n => n.id));
          if (sel.node && (ids.has(sel.node) || sel.node === AUTOMATIC_NODE_ID)) {
            selectedNode.value = sel.node;
          }
          if (Array.isArray(sel.chain)) {
            chain.value = sel.chain.filter((t: unknown) => typeof t === "string" && ids.has(t));
          }
          const connection = useConnectionStore();
          await (await connection.bridge()).profile.save(connection.buildProfileConfig());
        } catch {
          /* Selection override failed: the subscriptions are already synced, ignore. */
        }
        if (wasConnected) {
          const connection = useConnectionStore();
          const client = await connection.bridge();
          connection.applySnapshot(await client.connection.connect(useCoreStore().connectionMode));
        }
      }
      return count;
    }

    return {
      externalProfiles,
      activeExternalId,
      newProfileName,
      newProfileUrl,
      newProfileAutoUpdateHours,
      selectedFile,
      subUrl,
      rawProfile,
      profileKind,
      profileError,
      importError,
      importRequest,
      profileDialog,
      importDialog,
      profileNameInput,
      activeSub,
      currentExternal,
      importTarget,
      profileLabel,
      normalizeExternalRaw,
      persistExternal,
      persistActiveProfile,
      activateExternal,
      selectProfile,
      resetProfileDialog,
      openProfileDialog,
      closeProfileDialog,
      acceptDeepLinks,
      dismissImport,
      confirmImport,
      addExternal,
      chooseFile,
      refreshExternal,
      removeExternal,
      saveNodeTls,
      saveExternalEdit,
      saveExternalInfo,
      saveExternalNodes,
      saveExternalRules,
      importSub,
      copySubscription,
      buildLanSyncPayload,
      applyLanSyncPayload,
    };
  },
  { persist: { key: "airport.subscriptions", pick: ["activeExternalId"] } }
);
