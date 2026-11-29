<template>
  <section class="ip-card" :aria-label="t('exit.exitInfo')" :aria-busy="pending || loading">
    <header>
      <h2>{{ t("exit.exitInfo") }}</h2>
      <span class="ip-route">{{
        t((data?.viaProxy ?? connected) && !direct ? "exit.proxyExit" : "exit.directExit")
      }}</span><IconButton
        class="icon-button"
        :disabled="!data?.ip || !preferencesReady"
        :label="t(visible ? 'exit.hideIp' : 'exit.showIp')"
        :title="t(visible ? 'exit.hideIp' : 'exit.showIp')"
        @click="visible = !visible"
      >
        <EyeOff v-if="visible" :size="15" /><Eye v-else :size="15" /></IconButton
      ><IconButton
        class="icon-button"
        :label="t('exit.refreshExitIp')"
        :title="t('exit.refreshExitIp')"
        :disabled="loading || pending"
        @click="refresh"
      >
        <RefreshCw :size="15" :class="{ spin: loading || pending }" />
      </IconButton>
    </header>
    <strong
      class="ip-address"
      :title="
        data
          ? `${visible && data.ip ? data.ip + ' · ' : ''}${data.source} · ${new Date(data.checkedAt).toLocaleString(locale)}`
          : undefined
      "
      >{{ data?.ip ? (visible ? data.ip : "••••••••") : "—" }}</strong
    >
    <dl class="ip-details">
      <template v-for="[label, value] in details" :key="label"
        ><dt>{{ tx(label) }}</dt>
        <dd :title="value || t('common.unknown')">{{ value || t("common.unknown") }}</dd></template
      >
    </dl>
    <p v-if="preferenceError" class="ip-message error" role="status">{{ tx(preferenceError) }}</p>
    <p v-if="error" class="ip-message error" role="status">{{ tx(error) }}</p>
    <p v-else-if="data && !data.geo" class="ip-message">
      {{ t("exit.exitIpIsAvailableLocation") }}
    </p>
    <footer>
      <label class="ip-auto"
        ><ToggleSwitch v-model="autoRefresh" :label="t('exit.autoRefreshIp')" :disabled="!preferencesReady" /><span>{{
          t("exit.autoRefresh")
        }}</span></label
      ><small>300s</small>
    </footer>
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
  import ToggleSwitch from "./ui/ToggleSwitch.vue";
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
  const details = computed(
    () =>
      [
        ["exit.location", location.value],
        ["exit.provider", provider.value],
        ["exit.timezone", data.value?.geo?.timezone],
      ] as [string, string | undefined][]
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
        // 切换期间收到的旧网络结果不能进入当前路径的缓存。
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
      // 重连中的 IDLE 不是用户主动断开；保留已显示的信息，也不能读取直连缓存。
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
  .ip-card {
    min-width: 0;
    min-height: 0;
    height: 100%;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-4) var(--space-16);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--bg);
    box-shadow: var(--shadow-card);
  }
  .ip-card header {
    display: flex;
    align-items: center;
    gap: var(--space-4);
  }
  .ip-card h2 {
    flex: none;
    margin: 0;
    font-size: var(--font-body);
    font-weight: 600;
    white-space: nowrap;
  }
  .ip-route {
    flex: 1;
    min-width: 0;
    margin-left: var(--space-4);
    font-size: var(--font-body);
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ip-card header .icon-button {
    flex: none;
    width: 26px;
    height: 26px;
    min-height: 26px;
    padding: 0;
    border-color: transparent;
    border-radius: var(--radius-field);
    background: transparent;
    color: var(--muted);
  }
  .ip-address {
    display: block;
    min-width: 0;
    max-width: 100%;
    font-size: var(--font-title);
    line-height: 20px;
    font-weight: 650;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .ip-details {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--space-2) var(--space-12);
    margin: 0;
    font-size: var(--font-body);
    line-height: 18px;
  }
  .ip-details dt {
    color: var(--muted);
    white-space: nowrap;
  }
  .ip-details dd {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    margin: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .ip-card footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    margin-top: auto;
    color: var(--muted);
    font-size: var(--font-body);
  }
  .ip-auto {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    min-width: 0;
    white-space: nowrap;
  }
  .ip-auto > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ip-card footer small {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .ip-auto .toggle-switch {
    transform: scale(0.7);
    transform-origin: left center;
    margin-right: -10px;
  }
  .ip-message {
    margin: 0;
    color: var(--muted);
    font-size: var(--font-body);
  }
  .ip-message.error {
    color: var(--danger);
  }
</style>
