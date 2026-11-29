<script setup lang="ts">
  import { computed } from "vue";
  import { useApp } from "../../composables/useApp";
  import TrafficCard from "../../components/TrafficCard.vue";
  import SegmentedControl from "../../components/ui/SegmentedControl.vue";
  import ProgressBar from "../../components/ui/ProgressBar.vue";
  import Card from "../../components/ui/Card.vue";
  import ExitInfo from "../../components/ExitInfo.vue";
  import { usedTraffic } from "../../lib/subscription-info";
  import { ChevronRight, Link, Power, LoaderCircle, Zap } from "@lucide/vue";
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
    selectNode,
    regionCode,
    AUTOMATIC_NODE_ID,
    automaticNodeName,
    latencyTone,
    latencyLabel,
    testLatencies,
    testing,
    probeCancelling,
    probeSummary,
    automaticSelection,
    chain,
    chainActive,
    chainGroups,
    chainSummary,
    commitChain,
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
        ? t("overview.clickToDisconnect")
        : rawProfile.value
          ? t("overview.clickToConnect")
          : t("overview.addASubscriptionFirst")
  );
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
</script>
<template>
  <div class="ov">
    <Card class="card ov-hero" :aria-label="t('common.connectionStatus')">
      <div class="ov-hero-main">
        <BaseButton
          class="ov-power"
          :class="{ active: connected && !pending, pending }"
          :disabled="
            busy || ['PREPARING', 'CONNECTING', 'DISCONNECTING'].includes(phase) || !rawProfile || !selectedNode
          "
          :aria-busy="pending"
          :aria-label="
            connectionAction ? connectionHeading : connected ? t('overview.disconnect') : t('overview.connect')
          "
          @click="toggle"
        >
          <LoaderCircle v-if="pending" class="spin" :size="38" :stroke-width="2" /><Power
            v-else
            :size="40"
            :stroke-width="2.2"
          />
        </BaseButton>
        <div class="ov-state">
          <strong>{{ connectionHeading }}</strong>
          <span role="status" aria-live="polite">{{ connectionHint }}</span>
        </div>
        <BaseButton class="ov-node" @click="tab = 'nodes'">
          <span class="ov-node-text"
            ><small>{{ t("overview.currentNode") }}</small
            ><strong :title="chainActive ? chainSummary : tx(selectedNodeName)">{{
              chainActive ? chainSummary : tx(selectedNodeName)
            }}</strong
            ><span class="ov-node-sub"
              >{{ chainActive ? t("overview.chainMode") : t("overview.single") }} ·
              <span v-if="selectedLatencyText" class="ov-ms" :class="latencyTone(selectedNode)">{{
                selectedLatencyText
              }}</span><span v-else>{{ t("overview.latencyPending") }}</span></span
            ></span
          ><ChevronRight :size="18" />
        </BaseButton>
      </div>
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
            ]"
            :disabled="busy"
            @update:model-value="setConnectionMode($event as 'system' | 'tun')"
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
      </div>
      <div v-if="chainActive && chainGroups.length" class="ov-chain">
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
    </Card>
    <div class="ov-row">
      <TrafficCard />
      <Card class="card ov-sub" :aria-label="t('overview.subscriptionUsage')">
        <div class="ov-card-head">
          <div>
            <h2>{{ t("overview.subscriptionUsage") }}</h2>
            <span
              v-if="profileLabel !== 'overview.noActiveSubscription' && profileLabel !== 'subscriptions.generic'"
              class="pill tint"
              :title="tx(profileLabel)"
              >{{ tx(profileLabel) }}</span
            >
          </div>
          <BaseButton variant="link" @click="tab = 'sub'">{{ t("subscriptions.manage") }}</BaseButton>
        </div>
        <div class="ov-sub-value">
          <strong>{{ usage?.used !== undefined ? fmt(usage.used) : "—" }}</strong><span
            >/ {{ usage?.total !== undefined ? fmt(usage.total) : t("common.notProvided") }}</span
          >
        </div>
        <ProgressBar :value="usageRatio" :label="t('common.trafficUsage')" />
        <div class="ov-sub-foot">
          <span>{{
            usageRemaining
              ? t("overview.remaining", { amount: usageRemaining })
              : profileKind === "external"
                ? t("overview.usageIsManagedByYour")
                : t("overview.noActiveSubscription")
          }}</span><span v-if="usage?.expires">{{
            t("overview.expiresOn", { date: new Date(usage.expires).toLocaleDateString(locale) })
          }}</span>
        </div>
      </Card>
    </div>
    <div class="ov-row">
      <ExitInfo
        :direct="routeMode === 'direct'"
        :locale="locale"
        :connected="connected"
        :pending="busy || pending || guardBlocking"
        :network-key="`${connected ? 'proxy' : 'direct'}:${selectedNode}:${automaticSelection?.tag || ''}:${routeMode}`"
      />
      <Card class="card ov-quick" :aria-label="t('overview.quickAccess')">
        <div class="ov-card-head">
          <h2>{{ t("overview.quickAccess") }}</h2>
          <div>
            <BaseButton variant="link" :disabled="probeCancelling" @click="testLatencies()">
              {{
                probeCancelling ? t("overview.stopping") : testing ? t("nodes.stop") : t("nodes.test")
              }}</BaseButton><BaseButton variant="link" @click="tab = 'nodes'">{{ t("nodes.all") }}</BaseButton>
          </div>
        </div>
        <p v-if="probeSummary" class="probe-home-status" role="status">{{ tx(probeSummary) }}</p>
        <div v-if="nodes.length" class="ov-quick-list" role="radiogroup" :aria-label="t('overview.quickAccess')">
          <BaseButton
            role="radio"
            :aria-checked="selectedNode === AUTOMATIC_NODE_ID"
            :class="{ selected: selectedNode === AUTOMATIC_NODE_ID }"
            :disabled="busy || !nodes.some(node => node.agentOnline)"
            @click="selectNode(AUTOMATIC_NODE_ID)"
          >
            <span class="region-chip" aria-hidden="true"><Zap :size="13" /></span
            ><strong :title="automaticNodeName || t('nodes.automatic')">{{ t("nodes.automatic") }}</strong
            ><span
              v-if="selectedNode === AUTOMATIC_NODE_ID && connected && automaticSelection?.delay"
              class="ov-ms"
              :class="latencyTone(AUTOMATIC_NODE_ID)"
              >{{ automaticSelection.delay }} ms</span
            >
          </BaseButton>
          <BaseButton
            v-for="node in nodes.slice(0, 10)"
            :key="node.id"
            role="radio"
            :aria-checked="selectedNode === node.id"
            :class="{ selected: selectedNode === node.id }"
            :disabled="!node.agentOnline"
            @click="selectNode(node.id)"
          >
            <span class="region-chip" aria-hidden="true">{{ regionCode(node.region, node.name) || "··" }}</span><strong
              :title="node.name"
              >{{ node.name }}</strong
            ><span
              v-if="latencyLabel(node.id) !== 'nodes.notTested'"
              class="ov-ms"
              :class="latencyTone(node.id)"
              :title="tx(latencyLabel(node.id))"
              >{{ tx(latencyLabel(node.id)) }}</span
            >
          </BaseButton>
        </div>
        <div v-else class="empty-note">
          {{ t("nodes.noneAvailable") }}
          <BaseButton variant="link" @click="tab = 'sub'">
            {{ t("overview.addASubscription") }}
          </BaseButton>
        </div>
      </Card>
    </div>
  </div>
</template>
<style scoped lang="scss" src="./index.scss"></style>
