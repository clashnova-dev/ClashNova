<template>
  <section class="ip-strip" :aria-label="t('exit.exitInfo')" :aria-busy="pending || loading">
    <div class="ip-col">
      <span class="ip-label">{{
        t((data?.viaProxy ?? connected) && !direct ? "exit.proxyExit" : "exit.directExit")
      }}</span>
      <div class="ip-line">
        <strong
          class="ip-address"
          :title="
            data
              ? `${visible && data.ip ? data.ip + ' · ' : ''}${data.source} · ${new Date(data.checkedAt).toLocaleString(locale)}`
              : undefined
          "
          >{{ place }}</strong><IconButton
          class="ip-tool"
          :disabled="!data?.ip || !preferencesReady"
          :label="t(visible ? 'exit.hideIp' : 'exit.showIp')"
          :title="t(visible ? 'exit.hideIp' : 'exit.showIp')"
          @click="visible = !visible"
        >
          <EyeOff v-if="visible" :size="14" /><Eye v-else :size="14" />
        </IconButton>
      </div>
    </div>
    <div class="ip-col ip-col-wide">
      <span class="ip-label">{{ t("exit.provider") }}</span>
      <span v-if="notice" class="ip-text" :class="{ error: !!failure }" role="status" :title="notice">{{
        notice
      }}</span>
      <span v-else class="ip-text" :title="provider || t('common.unknown')">{{ provider || t("common.unknown") }}</span>
    </div>
    <div class="ip-col ip-col-end">
      <span class="ip-label" :title="t('exit.timezone')">{{ data?.geo?.timezone || t("exit.timezone") }}</span>
      <div class="ip-line">
        <IconButton
          class="ip-tool"
          :label="t('exit.refreshExitIp')"
          :title="t('exit.refreshExitIp')"
          :disabled="loading || pending"
          @click="refresh"
        >
          <RefreshCw :size="14" :class="{ spin: loading || pending }" /></IconButton
        ><button
          type="button"
          class="ip-auto"
          :class="{ on: autoRefresh }"
          :aria-pressed="autoRefresh"
          :aria-label="t('exit.autoRefreshIp')"
          :title="t('exit.autoRefreshIp')"
          :disabled="!preferencesReady"
          @click="autoRefresh = !autoRefresh"
        >
          {{ t("exit.autoRefresh") }}<template v-if="autoRefresh"> · 300s</template>
        </button>
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
  import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
  import { invoke } from "@tauri-apps/api/core";
  import {
    cachedExitInfo,
    refreshExitInfo,
    invalidateExitInfoRequest,
    type ExitInfo as Info,
  } from "../lib/exit-info-cache";
  import { RefreshCw, Eye, EyeOff } from "@lucide/vue";
  import IconButton from "./ui/IconButton.vue";
  import { readClientSetting, writeClientSetting, acceptBoolean, legacyBoolean } from "../lib/settings-store";
  import { translator, type Locale } from "../i18n";
  const props = defineProps<{
    locale: Locale;
    connected: boolean;
    networkKey: string;
    pending?: boolean;
    direct?: boolean;
  }>();
  const { t, tx } = translator(() => props.locale);
  const data = ref<Info | null>(props.pending ? null : cachedExitInfo(props.networkKey)),
    loading = ref(false),
    error = ref("");
  const visible = ref(false),
    autoRefresh = ref(false),
    preferencesReady = ref(false),
    preferenceError = ref("");
  const country = computed(() => {
    if (!data.value?.country) return "";
    try {
      return new Intl.DisplayNames([props.locale], { type: "region" }).of(data.value.country) || data.value.country;
    } catch {
      return data.value.country;
    }
  });
  const location = computed(() =>
    [...new Set([country.value, data.value?.geo?.region, data.value?.geo?.city].filter(Boolean))].join(" · ")
  );
  const provider = computed(() =>
    [data.value?.geo?.isp, data.value?.geo?.asn ? `AS${data.value.geo.asn}` : ""].filter(Boolean).join(" · ")
  );
  // Location first, then the address (masked unless the user chose to show it).
  const place = computed(() => {
    if (!data.value?.ip) return "—";
    return [location.value, visible.value ? data.value.ip : "••••••••"].filter(Boolean).join(" · ");
  });
  // Errors and partial results take the provider slot, so the strip never grows a second row.
  const failure = computed(() => preferenceError.value || error.value);
  const notice = computed(() =>
    failure.value ? tx(failure.value) : data.value && !data.value.geo ? t("exit.exitIpIsAvailableLocation") : ""
  );
  let generation = 0,
    stopped = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    clearTimeout(timer);
    if (autoRefresh.value && !stopped && !props.pending) timer = setTimeout(refresh, 300000);
  }
  watch([visible, autoRefresh], async () => {
    schedule();
    if (!preferencesReady.value) return;
    try {
      await Promise.all([
        writeClientSetting("ipVisible", visible.value, "airport.ip.visible"),
        writeClientSetting("ipAutoRefresh", autoRefresh.value, "airport.ip.autoRefresh"),
      ]);
    } catch (e) {
      preferencesReady.value = false;
      preferenceError.value = e instanceof Error ? e.message : String(e);
    }
  });
  async function refresh() {
    if (stopped || props.pending || loading.value) return;
    clearTimeout(timer);
    const run = ++generation;
    const key = props.networkKey;
    const viaProxy = props.connected;
    loading.value = true;
    error.value = "";
    if (!("__TAURI_INTERNALS__" in window)) {
      error.value = "exit.exitIpChecksAreAvailable";
      loading.value = false;
      return;
    }
    try {
      const value = await refreshExitInfo(key, async () => {
        const result = await invoke<Info>("get_exit_info", { viaProxy });
        // A result from the old network that arrives during a switch must not enter the current
        // path's cache.
        if (run !== generation || props.pending || result.viaProxy !== viaProxy || key !== props.networkKey) {
          throw new Error("native.networkChangedRecheckExit");
        }
        return result;
      });
      if (run === generation && !stopped && value?.viaProxy === props.connected) data.value = value;
    } catch (e) {
      if (run === generation && !stopped) {
        error.value = e instanceof Error ? e.message : String(e);
      }
    } finally {
      if (run === generation && !stopped) {
        loading.value = false;
        schedule();
      }
    }
  }
  watch(
    () => [props.networkKey, props.connected, props.pending] as const,
    (_, previous) => {
      generation++;
      invalidateExitInfoRequest(previous[0]);
      clearTimeout(timer);
      loading.value = false;
      error.value = "";
      // An IDLE while reconnecting is not the user disconnecting, so what is on screen stays and
      // the direct-connection cache is not read either.
      if (props.pending) return;
      data.value = cachedExitInfo(props.networkKey) ?? (data.value?.viaProxy === props.connected ? data.value : null);
      void refresh();
    }
  );
  onMounted(async () => {
    try {
      [visible.value, autoRefresh.value] = await Promise.all([
        readClientSetting("ipVisible", false, acceptBoolean, {
          key: "airport.ip.visible",
          parse: legacyBoolean,
        }),
        readClientSetting("ipAutoRefresh", true, acceptBoolean, {
          key: "airport.ip.autoRefresh",
          parse: legacyBoolean,
        }),
      ]);
      await nextTick();
      if (!stopped) preferencesReady.value = true;
    } catch (e) {
      preferenceError.value = e instanceof Error ? e.message : String(e);
    }
    if (!stopped) {
      if (data.value) schedule();
      else await refresh();
    }
  });
  onUnmounted(() => {
    stopped = true;
    generation++;
    invalidateExitInfoRequest(props.networkKey);
    clearTimeout(timer);
  });
</script>
<style lang="scss" scoped>
  // One quiet strip: exit, provider, then timezone with the refresh controls.
  .ip-strip {
    min-width: 0;
    display: flex;
    align-items: flex-start;
    gap: var(--space-24);
  }
  .ip-col {
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .ip-col-wide {
    flex: 1 1 0;
  }
  .ip-col-end {
    flex: none;
    align-items: flex-end;
  }
  .ip-label {
    max-width: 100%;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--font-caption);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ip-line {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    min-width: 0;
    min-height: 22px;
  }
  .ip-address,
  .ip-text {
    min-width: 0;
    overflow: hidden;
    font-size: var(--font-body);
    line-height: 22px;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .ip-address {
    font-weight: 650;
  }
  .ip-text.error {
    color: var(--danger);
  }
  .ip-tool {
    flex: none;
    width: 22px;
    height: 22px;
    min-height: 22px;
    padding: 0;
    border-color: transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--muted);
  }
  .ip-auto {
    flex: none;
    min-height: 22px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    font-size: var(--font-body);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .ip-auto.on {
    color: var(--accent-text);
  }
  .ip-auto:hover:not(:disabled) {
    background: none;
    text-decoration: underline;
  }
</style>
