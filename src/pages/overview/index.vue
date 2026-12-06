<script setup lang="ts">
  import { computed } from "vue";
  import { useApp } from "../../composables/useApp";
  import TrafficCard from "../../components/TrafficCard.vue";
  import SegmentedControl from "../../components/ui/SegmentedControl.vue";
  import ProgressBar from "../../components/ui/ProgressBar.vue";
  import ExitInfo from "../../components/ExitInfo.vue";
  import { usedTraffic } from "../../lib/subscription-info";
  import { ArrowRight, ChevronRight, Link, Power, LoaderCircle } from "@lucide/vue";
  import SelectMenu from "../../components/ui/SelectMenu.vue";
  import BaseButton from "../../components/ui/BaseButton.vue";
  const {
    t,
    tx,
    locale,
    tab,
    phase,
    phaseTone,
    connected,
    busy,
    guardBlocking,
    connectionAction,
    connectionProgress,
    rawProfile,
    selectedNode,
    selectedNodeName,
    selectedRegionLabel,
    selectedLatencyText,
    connectionDuration,
    label,
    toggle,
    routeMode,
    connectionMode,
    setRouteMode,
    setConnectionMode,
    profileKind,
    profileLabel,
    activeSub,
    externalProfiles,
    activeExternalId,
    fmt,
    nodes,
    AUTOMATIC_NODE_ID,
    latencyTone,
    automaticSelection,
    chain,
    chainActive,
    chainGroups,
    chainSummary,
    commitChain,
    cancelRequested,
  } = useApp();
  const pending = computed(
    () =>
      connectionAction.value !== null ||
      ["PREPARING", "CONNECTING", "RECONNECTING", "DISCONNECTING"].includes(phase.value)
  );
  const connectionHeading = computed(() =>
    connectionAction.value === "disconnect"
      ? t("status.disconnecting")
      : pending.value
        ? t(phase.value === "RECONNECTING" ? "status.reconnecting" : "status.connecting")
        : t(label.value)
  );
  const connectionHint = computed(() =>
    pending.value
      ? tx(
          connectionProgress.value ||
            (connectionAction.value === "disconnect" ? "status.disconnecting" : "startup.preparing")
        )
      : connected.value
        ? t("overview.usingNode", { node: chainActive.value ? chainSummary.value : tx(selectedNodeName.value) })
        : rawProfile.value
          ? t("overview.clickToConnect")
          : t("overview.addASubscriptionFirst")
  );
  // While a connect is in flight the toggle stays ENABLED and acts as "cancel"; it only goes
  // inert once the cancel has been requested (or during an ordinary disconnect).
  const cancellable = computed(() => connectionAction.value === "connect" && !cancelRequested.value);
  const toggleDisabled = computed(
    () =>
      !cancellable.value &&
      (busy.value ||
        ["PREPARING", "CONNECTING", "DISCONNECTING"].includes(phase.value) ||
        !rawProfile.value ||
        !selectedNode.value)
  );
  const hasProfileName = computed(
    () => profileLabel.value !== "overview.noActiveSubscription" && profileLabel.value !== "subscriptions.generic"
  );
  // Secondary line of the node strip: protocol (or chain mode) and the subscription it comes from.
  const nodeMeta = computed(() => {
    const protocol = nodes.value.find(node => node.id === selectedNode.value)?.protocol;
    return [
      chainActive.value
        ? t("overview.chainMode")
        : selectedNode.value === AUTOMATIC_NODE_ID
          ? t("nodes.automatic")
          : protocol
            ? tx(protocol)
            : "",
      hasProfileName.value ? tx(profileLabel.value) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  });
  // Proxy mode: single node vs a saved chain group (chain groups are kept per subscription).
  const activeGroupId = computed(
    () =>
      chainGroups.value.find(
        g => g.nodes.length === chain.value.length && g.nodes.every((n, i) => n === chain.value[i])
      )?.id ?? ""
  );
  const chainGroupOptions = computed(() => [
    ...(activeGroupId.value ? [] : [{ value: "", label: t("overview.customChain") }]),
    ...chainGroups.value.map(g => ({ value: g.id, label: g.name })),
  ]);
  async function setProxyMode(mode: "single" | "chain") {
    if (busy.value || chainActive.value === (mode === "chain")) return;
    if (mode === "single") {
      await commitChain([]);
      return;
    }
    const group = chainGroups.value[0];
    if (group) await commitChain([...group.nodes]);
    else tab.value = "nodes";
  }
  async function pickChainGroup(id: string) {
    const group = chainGroups.value.find(g => g.id === id);
    if (group) await commitChain([...group.nodes]);
  }

  // One shape for both subscription kinds, so the usage card always has the same rows.
  const usage = computed<{ used?: number; total?: number; expires?: number } | undefined>(() => {
    if (profileKind.value !== "external") {
      const sub = activeSub.value;
      return sub
        ? {
            used: sub.usedChargedBytes,
            total: sub.limitBytes,
            expires: sub.expiresAt ? new Date(sub.expiresAt).getTime() : undefined,
          }
        : undefined;
    }
    const info = externalProfiles.value.find(item => item.id === activeExternalId.value)?.usage;
    return info
      ? {
          used: usedTraffic(info),
          total: info.total && info.total > 0 ? info.total : undefined,
          expires: info.expire ? info.expire * 1000 : undefined,
        }
      : undefined;
  });
  const usageRatio = computed(() =>
    usage.value?.used !== undefined && usage.value.total
      ? Math.min(100, Math.round((usage.value.used / usage.value.total) * 100))
      : 0
  );
  const usageRemaining = computed(() =>
    usage.value?.used !== undefined && usage.value.total !== undefined
      ? fmt(Math.max(0, usage.value.total - usage.value.used))
      : ""
  );
  // Number and unit are styled apart; an unknown allowance shows a dash, never a made-up figure.
  const remainingParts = computed(() => {
    const [value, unit = ""] = usageRemaining.value ? usageRemaining.value.split(" ") : ["—"];
    return { value, unit };
  });
  const planLine = computed(() =>
    [
      hasProfileName.value ? tx(profileLabel.value) : "",
      usage.value?.expires
        ? t("overview.expiresOn", { date: new Date(usage.value.expires).toLocaleDateString(locale.value) })
        : "",
    ]
      .filter(Boolean)
      .join(" · ")
  );
</script>
<template>
  <div class="ov">
    <section class="ov-hero" :aria-label="t('common.connectionStatus')">
      <div class="ov-hero-text">
        <h2 class="ov-title">{{ connectionHeading }}</h2>
        <p class="ov-hint" role="status" aria-live="polite">{{ connectionHint }}</p>
        <div class="ov-actions">
          <BaseButton
            variant="primary"
            class="ov-toggle"
            :class="{ pending }"
            :disabled="toggleDisabled"
            :aria-busy="pending"
            @click="toggle"
          >
            <LoaderCircle v-if="pending" class="spin" :size="16" />{{
              cancellable
                ? t("status.cancelConnect")
                : pending
                  ? connectionHeading
                  : connected
                    ? t("overview.disconnect")
                    : t("overview.connect")
            }}
          </BaseButton>
          <BaseButton variant="link" @click="tab = 'nodes'">
            {{ t("overview.switchNode") }}<ArrowRight :size="15" />
          </BaseButton>
        </div>
      </div>
      <!-- Pointer shortcut for the same toggle; the labelled button above is the one exposed to keyboard and AT. -->
      <button
        type="button"
        class="ov-dial"
        :class="[{ active: connected && !pending, pending }, phaseTone]"
        :disabled="toggleDisabled"
        tabindex="-1"
        aria-hidden="true"
        @click="toggle"
      >
        <span class="ov-dial-disc">
          <LoaderCircle v-if="pending" class="spin" :size="30" :stroke-width="2" /><Power
            v-else
            :size="30"
            :stroke-width="2.2"
          />
        </span>
        <span class="ov-dial-dot" />
      </button>
    </section>
    <BaseButton class="ov-node" :aria-label="t('overview.currentNode')" @click="tab = 'nodes'">
      <span class="ov-node-chip" aria-hidden="true">{{ selectedRegionLabel }}</span>
      <span class="ov-node-text"
        ><strong :title="chainActive ? chainSummary : tx(selectedNodeName)">{{
          chainActive ? chainSummary : tx(selectedNodeName)
        }}</strong
        ><span class="ov-node-sub" :title="nodeMeta">{{ nodeMeta }}</span></span
      >
      <span class="ov-node-stat"
        ><small>{{ t("overview.nodeLatency") }}</small
        ><span v-if="selectedLatencyText" class="ov-ms" :class="latencyTone(selectedNode)">{{
          selectedLatencyText
        }}</span
        ><span v-else class="ov-node-na" :title="t('overview.latencyPending')">—</span></span
      >
      <span class="ov-node-stat"
        ><small>{{ t("overview.connectedFor") }}</small
        ><span :class="connectionDuration ? 'ov-node-time' : 'ov-node-na'">{{ connectionDuration || "—" }}</span></span
      >
      <ChevronRight :size="18" />
    </BaseButton>
    <div class="ov-band">
      <div class="ov-field">
        <span class="ov-label">{{ t("overview.proxyMode") }}</span>
        <SegmentedControl
          :model-value="chainActive ? 'chain' : 'single'"
          :label="t('overview.proxyMode')"
          :options="[
            { value: 'single', label: t('overview.single') },
            { value: 'chain', label: t('overview.chainMode') },
          ]"
          :disabled="busy"
          @update:model-value="setProxyMode($event as 'single' | 'chain')"
        />
      </div>
      <div class="ov-field">
        <span class="ov-label">{{ t("overview.handling") }}</span>
        <SegmentedControl
          :model-value="connectionMode"
          :label="t('common.proxyHandling')"
          :options="[
            { value: 'system', label: t('common.systemProxy') },
            { value: 'tun', label: 'TUN' },
            { value: 'manual', label: t('settings.manualProxy') },
          ]"
          :disabled="busy"
          @update:model-value="setConnectionMode($event as 'system' | 'tun' | 'manual')"
        />
      </div>
      <div class="ov-field">
        <span class="ov-label">{{ t("overview.routing") }}</span>
        <SegmentedControl
          :model-value="routeMode"
          :label="t('common.routing')"
          :options="[
            { value: 'rule', label: t('common.rule') },
            { value: 'global', label: t('overview.global') },
            { value: 'direct', label: t('connections.direct') },
          ]"
          :disabled="busy"
          @update:model-value="setRouteMode($event as 'rule' | 'global' | 'direct')"
        />
      </div>
      <div v-if="chainActive && chainGroups.length" class="ov-field">
        <span class="ov-label">{{ t("overview.chainGroup") }}</span>
        <SelectMenu
          class="ov-group"
          :model-value="activeGroupId"
          :icon="Link"
          :label="t('overview.chainGroup')"
          :options="chainGroupOptions"
          @update:model-value="pickChainGroup"
        />
      </div>
    </div>
    <div class="ov-row ov-row-main">
      <TrafficCard />
      <section class="ov-sub" :aria-label="t('overview.subscriptionUsage')">
        <div class="ov-head">
          <h2>{{ t("overview.subscriptionUsage") }}</h2>
          <BaseButton variant="link" @click="tab = 'sub'">
            {{ t("subscriptions.manage") }}<ArrowRight :size="15" />
          </BaseButton>
        </div>
        <div class="ov-sub-value">
          <strong>{{ remainingParts.value }}</strong><span v-if="remainingParts.unit">{{ remainingParts.unit }}</span>
        </div>
        <span class="ov-sub-caption">{{
          usageRemaining
            ? t("overview.remainingTraffic")
            : profileKind === "external" && rawProfile
              ? t("overview.usageIsManagedByYour")
              : t("overview.noActiveSubscription")
        }}</span>
        <ProgressBar :value="usageRatio" :label="t('common.trafficUsage')" />
        <div class="ov-sub-foot">
          <span v-if="usage?.used !== undefined">{{
            t("overview.usedOf", {
              used: fmt(usage.used),
              total: usage.total !== undefined ? fmt(usage.total) : t("common.notProvided"),
            })
          }}</span>
          <span v-if="planLine" :title="planLine">{{ planLine }}</span>
        </div>
      </section>
    </div>
    <ExitInfo
      class="ov-exit"
      :direct="routeMode === 'direct'"
      :locale="locale"
      :connected="connected"
      :pending="busy || pending || guardBlocking"
      :network-key="`${connected ? 'proxy' : 'direct'}:${selectedNode}:${automaticSelection?.tag || ''}:${routeMode}`"
    />
  </div>
</template>
<style scoped lang="scss" src="./index.scss"></style>
