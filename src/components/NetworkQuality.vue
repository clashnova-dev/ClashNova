<script setup lang="ts">
  import { computed, ref, watch } from "vue";
  import { invoke } from "@tauri-apps/api/core";
  import { Activity, Download, Eye, EyeOff, RefreshCw, ShieldCheck, Shield, ShieldAlert } from "@lucide/vue";
  import BaseButton from "./ui/BaseButton.vue";
  import IconButton from "./ui/IconButton.vue";
  import UnlockCheck from "./UnlockCheck.vue";
  import { useApp } from "../composables/useApp";
  import { useNetworkQuality } from "../composables/useNetworkQuality";
  import { latencyStats, maskIp, qualityScores } from "../lib/network-quality";
  import { services } from "../lib/quality-services";
  import { exportQualityReport } from "../lib/quality-report";
  import type { ExitInfo } from "../lib/exit-info-cache";
  import type { Text } from "../i18n";
  import type { PrivacyTone } from "../lib/privacy-check";

  const props = defineProps<{
    checkHealth: () => Promise<void>;
    cancelHealth: () => void;
    healthBusy: boolean;
    privacy: { label: string; text: Text; tone: PrivacyTone }[];
  }>();
  const emit = defineEmits<{ security: []; running: [value: boolean] }>();
  const {
    t,
    tx,
    locale,
    isNative,
    connected,
    phase,
    connectionMode,
    routeMode,
    selectedNode,
    selectedNodeName,
    rawProfile,
  } = useApp();
  const quality = useNetworkQuality();
  const {
    current,
    currentId,
    history,
    running,
    progress,
    total,
    blocked,
    error,
    serviceError,
    checkingConnection,
    checkingServices,
    includeSpeed,
  } = quality;
  const stats = computed(() => latencyStats(current.value?.samples || []));
  const scores = computed(() => qualityScores(current.value, services.length));
  const showIp = ref(false),
    ipLoading = ref(false),
    ipError = ref(""),
    exporting = ref(false),
    exportStatus = ref("");
  const ip = ref<ExitInfo>();
  let ipGeneration = 0;
  watch([phase, selectedNode, currentId, connectionMode, routeMode, rawProfile], () => {
    ipGeneration++;
    ip.value = undefined;
    ipError.value = "";
    ipLoading.value = false;
  });
  const occupied = computed(() => running.value || blocked.value || props.healthBusy || ipLoading.value);
  watch(running, value => emit("running", value));
  const display = (value: number | null | undefined, suffix = "") =>
    value == null ? "—" : `${Number(value.toFixed(1))}${suffix}`;
  async function refreshIp() {
    if (ipLoading.value || !isNative || blocked.value) return;
    const ticket = ++ipGeneration,
      viaProxy = connected.value;
    ipLoading.value = true;
    ipError.value = "";
    try {
      const value = await invoke<ExitInfo>("get_exit_info", { viaProxy });
      if (ticket === ipGeneration && value.viaProxy === viaProxy) ip.value = value;
    } catch (reason) {
      if (ticket === ipGeneration) ipError.value = String(reason);
    } finally {
      if (ticket === ipGeneration) ipLoading.value = false;
    }
  }
  function cancelAll() {
    quality.cancel();
    props.cancelHealth();
    ipGeneration++;
    ipLoading.value = false;
  }
  async function fullCheck() {
    if (occupied.value || !currentId.value) return;
    await Promise.allSettled([props.checkHealth(), refreshIp(), quality.run([currentId.value], includeSpeed.value)]);
  }
  async function checkServices(ids: string[]) {
    if (currentId.value && !occupied.value) await quality.runServices(currentId.value, ids);
  }
  async function exportReport() {
    if (exporting.value) return;
    exporting.value = true;
    exportStatus.value = "";
    try {
      // 默认导出遮挡后的 IP，跟随页面“显示 IP”操作也不会泄漏完整地址。
      const saved = await exportQualityReport(
        {
          title: t("quality.tab"),
          subtitle: `${tx(selectedNodeName.value)} · ${current.value?.checkedAt ? new Date(current.value.checkedAt).toLocaleString(locale.value) : t("check.notRun")}`,
          metrics: [
            { label: t("quality.overall"), value: display(scores.value.overall) },
            { label: t("quality.connection"), value: display(scores.value.connection) },
            {
              label: `${t("quality.availability")} (${scores.value.observed}/${services.length})`,
              value: display(scores.value.availability),
            },
            { label: t("speed.ping"), value: display(stats.value.latency, " ms") },
          ],
          sections: [
            {
              title: t("quality.connection"),
              columns: 2,
              lines: [
                `${t("quality.jitter")}: ${display(stats.value.jitter, " ms")}`,
                `${t("quality.failure")}: ${display(stats.value.failure, "%")}`,
                `${t("speed.download")}: ${display(current.value?.download, " Mbps")}`,
                `${t("speed.upload")}: ${display(current.value?.upload, " Mbps")}`,
              ],
            },
            {
              title: t("quality.ipTitle"),
              lines: [
                `${t("check.exitIp")}: ${maskIp(ip.value?.ip || "")} · ${ip.value?.country || "—"}`,
                `${t("quality.source")}: ${ip.value?.source || "—"} · ${ip.value?.checkedAt || "—"}`,
                `${t("quality.reputation")}: ${t("quality.unassessed")}`,
              ],
            },
            {
              title: t("check.privacy"),
              lines: props.privacy.map(
                item =>
                  `${item.label}: ${t(item.tone === "bad" ? "quality.risk" : item.tone === "ok" ? "quality.observed" : "quality.unconfirmed")}`
              ),
            },
            {
              title: t("quality.availability"),
              columns: 2,
              lines: services.map(
                service =>
                  `${t(service.name)}: ${t(statusKey(current.value?.services.find(item => item.serviceId === service.id)?.status))}`
              ),
            },
            {
              title: t("quality.method"),
              note: true,
              lines: [t("quality.scoreNote")],
            },
          ],
        },
        isNative
      );
      if (saved) exportStatus.value = "quality.exported";
    } catch {
      exportStatus.value = "quality.exportFailed";
    } finally {
      exporting.value = false;
    }
  }
  function statusKey(status?: string) {
    return (
      (
        {
          available: "unlock.available",
          partial: "unlock.partial",
          region_blocked: "unlock.regionBlocked",
          unreachable: "unlock.unreachable",
          unknown: "unlock.unknown",
        } as const
      )[status as "available"] || "unlock.pending"
    );
  }
</script>

<template>
  <div class="quality">
    <section class="quality__overview" :aria-label="t('quality.tab')">
      <header class="quality__header">
        <div class="quality__identity">
          <h2>{{ tx(selectedNodeName) || t("nodes.notSelected") }}</h2>
          <p>
            <span class="quality__dot" :class="{ 'quality__dot--on': connected }" />{{
              t(connected ? "quality.connected" : "quality.disconnected")
            }}
          </p>
        </div>
        <div class="quality__actions">
          <BaseButton :disabled="!current || running || exporting" @click="exportReport"
            ><Download :size="16" />{{ t("quality.export") }}</BaseButton
          >
          <BaseButton v-if="checkingConnection" @click="cancelAll"
            >{{ t("quality.cancel") }} {{ progress }}/{{ total }}</BaseButton
          >
          <BaseButton v-else variant="primary" :disabled="occupied || !isNative || !currentId" @click="fullCheck"
            ><Activity :size="16" />{{ t(healthBusy || ipLoading ? "check.running" : "quality.start") }}</BaseButton
          >
        </div>
      </header>
      <label class="quality__bandwidth"
        ><input v-model="includeSpeed" type="checkbox" :disabled="running" />{{ t("quality.withSpeed") }}</label
      >
      <div class="quality__scores">
        <div>
          <span>{{ t("quality.overall") }}</span><strong>{{ display(scores.overall) }}<small>/100</small></strong>
        </div>
        <div>
          <span>{{ t("quality.connection") }}</span><strong>{{ display(scores.connection) }}<small>/100</small></strong>
        </div>
        <div>
          <span>{{ t("quality.reputation") }}</span><strong class="quality__unknown">{{
            t("quality.unassessed")
          }}</strong>
        </div>
      </div>
      <div class="quality__metrics">
        <div>
          <span>{{ t("speed.ping") }}</span><strong>{{ display(stats.latency, " ms") }}</strong>
        </div>
        <div>
          <span>{{ t("quality.jitter") }}</span><strong>{{ display(stats.jitter, " ms") }}</strong>
        </div>
        <div>
          <span>{{ t("quality.failure") }}</span><strong>{{ display(stats.failure, "%") }}</strong>
        </div>
        <div>
          <span>{{ t("speed.download") }}</span><strong>{{ display(current?.download, " Mbps") }}</strong>
        </div>
        <div>
          <span>{{ t("speed.upload") }}</span><strong>{{ display(current?.upload, " Mbps") }}</strong>
        </div>
      </div>
      <details class="quality__method">
        <summary>{{ t("quality.method") }}</summary>
        <p>{{ t("quality.scoreNote") }}</p>
      </details>
      <p v-if="current" class="quality__note">
        {{ t("check.checkedAt", { time: new Date(current.checkedAt).toLocaleString(locale) }) }}
      </p>
      <p v-if="error || current?.error" class="form-error" role="alert">{{ tx(error || current?.error) }}</p>
      <p v-if="!isNative" class="quality__note">{{ t("check.desktopOnly") }}</p>
      <p v-if="exportStatus" role="status" class="quality__note">{{ t(exportStatus as "quality.exported") }}</p>
    </section>
    <div class="quality__columns">
      <section class="quality__ip">
        <header class="quality__header">
          <h3>{{ t("quality.ipTitle") }}</h3>
          <div class="quality__actions">
            <IconButton :label="t(showIp ? 'exit.hideIp' : 'exit.showIp')" @click="showIp = !showIp"
              ><EyeOff v-if="showIp" :size="16" /><Eye v-else :size="16"
            /></IconButton>
            <IconButton
              :label="t('exit.refreshExitIp')"
              :disabled="ipLoading || blocked || !isNative"
              @click="refreshIp"
              ><RefreshCw :size="16" :class="{ spin: ipLoading }"
            /></IconButton>
          </div>
        </header>
        <dl class="quality__facts">
          <div>
            <dt>{{ t("check.exitIp") }}</dt>
            <dd>{{ showIp ? ip?.ip || "—" : maskIp(ip?.ip || "") }}</dd>
          </div>
          <div>
            <dt>{{ t("exit.provider") }}</dt>
            <dd>{{ ip?.geo?.isp || "—" }}</dd>
          </div>
          <div>
            <dt>ASN</dt>
            <dd>{{ ip?.geo?.asn ? `AS${ip.geo.asn}` : "—" }}</dd>
          </div>
          <div>
            <dt>{{ t("quality.location") }}</dt>
            <dd>{{ [ip?.country, ip?.geo?.region, ip?.geo?.city].filter(Boolean).join(" · ") || "—" }}</dd>
          </div>
          <div>
            <dt>{{ t("quality.ipType") }}</dt>
            <dd>{{ t("quality.unassessed") }}</dd>
          </div>
          <div>
            <dt>{{ t("quality.blacklist") }}</dt>
            <dd>{{ t("quality.unassessed") }}</dd>
          </div>
        </dl>
        <p v-if="ip" class="quality__note">
          {{ t("quality.source") }}: {{ ip.source }} · {{ new Date(ip.checkedAt).toLocaleString(locale) }} ·
          {{ t(ip.viaProxy && routeMode !== "direct" ? "exit.proxyExit" : "exit.directExit") }}
        </p>
        <p v-if="ipError" class="form-error" role="alert">{{ tx(ipError) }}</p>
      </section>
      <section>
        <header class="quality__header">
          <h3>{{ t("check.privacy") }}</h3>
          <BaseButton variant="link" @click="emit('security')">{{ t("quality.details") }}</BaseButton>
        </header>
        <ul class="quality__privacy">
          <li v-for="item in privacy" :key="item.label">
            <component
              :is="item.tone === 'ok' ? ShieldCheck : item.tone === 'bad' ? ShieldAlert : Shield"
              :size="16"
            /><span>{{ item.label }}</span
            ><strong :class="`quality__tone--${item.tone}`">{{
              t(item.tone === "bad" ? "quality.risk" : item.tone === "ok" ? "quality.observed" : "quality.unconfirmed")
            }}</strong>
          </li>
        </ul>
      </section>
    </div>
    <UnlockCheck
      :disabled="occupied || !isNative || !currentId"
      :report="current?.services"
      :checking="checkingServices"
      :check-error="serviceError"
      @cancel="quality.cancel()"
      :run-check="checkServices"
    />
    <section v-if="currentId && history[currentId]?.length" class="quality__history">
      <h3>{{ t("quality.history") }}</h3>
      <p class="quality__note">{{ t("quality.historyNote") }}</p>
      <div v-for="item in [...history[currentId]].reverse()" :key="item.checkedAt" class="quality__history-row">
        <time>{{ new Date(item.checkedAt).toLocaleString(locale) }}</time><span
          >{{ display(latencyStats(item.samples).latency, " ms") }} · {{ t("quality.connection") }}
          {{ display(qualityScores(item, services.length).connection) }}</span
        >
      </div>
    </section>
  </div>
</template>
<style scoped lang="scss" src="./NetworkQuality.scss"></style>
