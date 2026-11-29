<script setup lang="ts">
  import { computed, ref, watch, onMounted, onUnmounted } from "vue";
  import { ArrowDown, ArrowUp } from "@lucide/vue";
  import { useApp } from "../composables/useApp";
  import { bindConnectionWatch } from "../lib/connection-watch";
  import { trafficWindow, type TrafficSnapshot } from "../lib/traffic-window";
  const { connected, isNative, t, fmt } = useApp();
  // The native /traffic sampler shares rates with the tray and retains timestamped history.
  const RATE_WINDOW = 60;
  const CHART_W = 360;
  const CHART_H = 72;
  const live = ref({ down: 0, up: 0, downTotal: 0, upTotal: 0 });
  const history = ref<{ down: number; up: number }[]>([]);
  let stopped = false;
  let sampling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const trafficWatch = bindConnectionWatch("summary");
  function clearRates() {
    live.value = { ...live.value, down: 0, up: 0 };
    history.value = [];
  }
  async function sample() {
    if (stopped || sampling) return;
    clearTimeout(timer);
    sampling = true;
    try {
      if (!document.hidden) {
        const { invoke } = await import("@tauri-apps/api/core");
        const snapshot = await invoke<TrafficSnapshot>("connection_traffic");
        if (stopped || document.hidden) return;
        const running = connected.value && snapshot.running;
        live.value = {
          down: running ? snapshot.downloadSpeed : 0,
          up: running ? snapshot.uploadSpeed : 0,
          downTotal: snapshot.downloadTotal,
          upTotal: snapshot.uploadTotal,
        };
        // Replace the window, never append a second copy of an unchanged native sample.
        history.value = trafficWindow(running ? snapshot.history : []);
      }
    } catch {
      // A failed IPC read must not leave an old nonzero rate frozen on screen.
      clearRates();
    } finally {
      sampling = false;
      if (!stopped) timer = setTimeout(sample, 1000);
    }
  }
  function visibilityChanged() {
    clearRates();
    if (!document.hidden) void sample();
  }
  watch(connected, value => {
    if (!value) clearRates();
  });
  onMounted(() => {
    if (!isNative) return;
    trafficWatch.start();
    document.addEventListener("visibilitychange", visibilityChanged);
    void sample();
  });
  onUnmounted(() => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", visibilityChanged);
    trafficWatch.stop();
  });
  function rate(value: number) {
    if (value < 1024) return { value: String(Math.round(value)), unit: "B/s" };
    if (value < 1024 ** 2) return { value: (value / 1024).toFixed(value < 10240 ? 1 : 0), unit: "KB/s" };
    return { value: (value / 1024 ** 2).toFixed(1), unit: "MB/s" };
  }
  const chart = computed(() => {
    // Missing seconds stay empty instead of compressing time across sampling gaps.
    const samples = Array.from({ length: RATE_WINDOW }, (_, i) => {
      const index = i - (RATE_WINDOW - history.value.length);
      return index >= 0 ? history.value[index] : { down: 0, up: 0 };
    });
    const max = Math.max(...samples.flatMap(item => [item.down, item.up]), 1);
    const top = 4;
    const bottom = CHART_H - 1;
    const height = bottom - top;
    const step = CHART_W / (RATE_WINDOW - 1);
    const y = (value: number) => top + height - (value / max) * height;
    const coords = samples.map((item, index) => ({
      x: index * step,
      down: y(item.down),
      up: y(item.up),
    }));
    const line = (key: "down" | "up") =>
      coords.map(point => `${point.x.toFixed(1)},${point[key].toFixed(1)}`).join(" ");
    const area = (key: "down" | "up") =>
      `M0,${bottom.toFixed(1)} ${coords.map(point => `L${point.x.toFixed(1)},${point[key].toFixed(1)}`).join(" ")} L${CHART_W},${bottom.toFixed(1)} Z`;
    // Dashed guides matching the reference monitor's horizontal scale.
    const grids = [0.25, 0.5, 0.75, 1].map(ratio => top + height * (1 - ratio));
    return {
      downLine: line("down"),
      upLine: line("up"),
      downArea: area("down"),
      upArea: area("up"),
      grids,
    };
  });
</script>
<template>
  <section class="card ov-rates" :aria-label="t('overview.liveRates')">
    <div class="ov-rate-stats">
      <div class="ov-rate" role="group" :aria-label="t('overview.downloadRate')">
        <div class="ov-rate-head">
          <ArrowDown class="ov-down" :size="14" :stroke-width="2.4" />{{ t("common.download") }}
        </div>
        <div class="ov-rate-value">
          <strong>{{ rate(live.down).value }}</strong><span>{{ rate(live.down).unit }}</span>
        </div>
      </div>
      <div class="ov-rate ov-rate-end" role="group" :aria-label="t('overview.uploadRate')">
        <div class="ov-rate-head">
          <ArrowUp class="ov-up" :size="14" :stroke-width="2.4" />{{ t("overview.upload") }}
        </div>
        <div class="ov-rate-value">
          <strong>{{ rate(live.up).value }}</strong><span>{{ rate(live.up).unit }}</span>
        </div>
      </div>
    </div>
    <svg
      class="ov-spark"
      role="img"
      :aria-label="t('overview.liveRates')"
      :viewBox="`0 0 ${CHART_W} ${CHART_H}`"
      preserveAspectRatio="none"
    >
      <g class="ov-grid" aria-hidden="true">
        <line v-for="(y, index) in chart.grids" :key="index" x1="0" :y1="y" :x2="CHART_W" :y2="y" />
      </g>
      <path class="ov-down-area" :d="chart.downArea" />
      <path class="ov-up-area" :d="chart.upArea" />
      <polyline class="ov-up" :points="chart.upLine" />
      <polyline class="ov-down" :points="chart.downLine" />
    </svg>
    <div class="ov-rate-foot">
      <span>{{ t("overview.sessionTraffic", { down: fmt(live.downTotal), up: fmt(live.upTotal) }) }}</span>
      <span>{{ t("overview.lastSixtySeconds") }}</span>
    </div>
  </section>
</template>
<style scoped lang="scss" src="./TrafficCard.scss"></style>
