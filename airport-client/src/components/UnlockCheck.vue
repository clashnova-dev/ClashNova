<script setup lang="ts">
  import { computed, onUnmounted, ref, watch } from "vue";
  import { invoke } from "@tauri-apps/api/core";
  import { RefreshCw } from "@lucide/vue";
  import HelpTip from "./ui/HelpTip.vue";
  import BaseButton from "./ui/BaseButton.vue";
  import { useApp } from "../composables/useApp";
  import type { MessageKey, Text } from "../i18n";

  const { t, tx, isNative, connected, selectedNode, selectedNodeName } = useApp();

  import { services, type ServiceResult } from "../lib/quality-services";
  const props = defineProps<{
    disabled?: boolean;
    checking?: boolean;
    checkError?: string;
    report?: ServiceResult[];
    runCheck?: (ids: string[]) => Promise<void>;
  }>();
  const emit = defineEmits<{ running: [value: boolean]; cancel: [] }>();
  type Status = "available" | "partial" | "region_blocked" | "unreachable" | "unknown";
  type Item = { serviceId: string; status: Status; region: string };
  type Group = "all" | "ai" | "streaming" | "other";

  const icons = import.meta.glob("../assets/unlock/*.png", {
    eager: true,
    import: "default",
    // The desktop CSP allows packaged images, but deliberately forbids data: URLs.
    query: "?no-inline",
  }) as Record<string, string>;
  const failedLogos = ref<Record<string, boolean>>({});

  function logo(id: string) {
    return icons[`../assets/unlock/${id}.png`] ?? "";
  }

  const statusText: Record<Status, MessageKey> = {
    available: "unlock.available",
    partial: "unlock.partial",
    region_blocked: "unlock.regionBlocked",
    unreachable: "unlock.unreachable",
    unknown: "unlock.unknown",
  };

  const filters: { id: Group; label: MessageKey }[] = [
    { id: "all", label: "unlock.all" },
    { id: "ai", label: "unlock.ai" },
    { id: "streaming", label: "unlock.streaming" },
    { id: "other", label: "unlock.other" },
  ];

  const filter = ref<Group>("all");
  const results = ref<Record<string, Item>>({});
  const running = ref(false);
  const isRunning = computed(() => running.value || props.checking);
  const ran = ref(false);
  const error = ref<Text>("");
  const busy = ref<string[]>([]);
  let ticket = 0;

  const filtered = computed(() =>
    filter.value === "all" ? services : services.filter(service => service.group === filter.value)
  );
  const nodeLabel = computed(() =>
    t("unlock.currentNode", { name: tx(selectedNodeName.value) || t("nodes.notSelected") })
  );

  function statusKey(id: string): MessageKey {
    const status = results.value[id]?.status;
    return status ? statusText[status] : "unlock.pending";
  }

  async function run(ids: string[], refresh: boolean) {
    if (isRunning.value || props.disabled) return;
    if (props.runCheck) {
      busy.value = ids;
      try {
        await props.runCheck(ids);
      } finally {
        busy.value = [];
      }
      return;
    }
    const current = ++ticket;
    running.value = true;
    emit("running", true);
    busy.value = ids;
    error.value = "";
    if (!isNative) {
      error.value = "unlock.desktopOnly";
    } else if (!connected.value) {
      error.value = "unlock.needConnection";
    } else {
      try {
        const report = await invoke<{ items: Item[] }>("unlock_check", {
          nodeId: selectedNode.value,
          services: ids,
          refresh,
        });
        if (current !== ticket) return;
        for (const item of report.items) results.value[item.serviceId] = item;
      } catch (reason) {
        if (current !== ticket) return;
        error.value = reason instanceof Error ? reason.message : String(reason);
      }
    }
    if (current === ticket) {
      running.value = false;
      emit("running", false);
      ran.value = true;
      busy.value = [];
    }
  }

  watch(
    () => props.report,
    report => {
      results.value = Object.fromEntries((report || []).map(item => [item.serviceId, item]));
      ran.value = !!report?.length;
    },
    { immediate: true }
  );
  watch([selectedNode, connected], () => {
    if (props.runCheck) return;
    ticket++;
    results.value = {};
    ran.value = false;
    if (running.value && isNative) void invoke("unlock_cancel").catch(() => undefined);
    running.value = false;
    busy.value = [];
    emit("running", false);
  });
  onUnmounted(() => {
    ticket += 1;
    if (isNative) void invoke("unlock_cancel").catch(() => undefined);
  });
</script>

<template>
  <section class="card unlock" :aria-label="t('unlock.title')" :aria-busy="isRunning">
    <header class="unlock-head">
      <h2>{{ t("unlock.title") }}<HelpTip :text="t('unlock.subtitle')" /></h2>
      <BaseButton v-if="checking" @click="emit('cancel')">{{ t("quality.cancel") }}</BaseButton>
      <BaseButton
        v-else
        variant="primary"
        :disabled="isRunning || disabled"
        @click="
          run(
            filtered.map(service => service.id),
            ran
          )
        "
      >
        <RefreshCw :size="16" :stroke-width="2" />{{
          isRunning ? t("unlock.running") : ran ? t("unlock.again") : t("unlock.start")
        }}
      </BaseButton>
    </header>
    <div class="unlock-tools">
      <div class="unlock-filters" role="group" :aria-label="t('unlock.title')">
        <BaseButton
          v-for="item in filters"
          :key="item.id"
          :aria-pressed="filter === item.id"
          :class="{ chosen: filter === item.id }"
          @click="filter = item.id"
        >
          {{ t(item.label) }}
        </BaseButton>
      </div>
      <span class="unlock-node">{{ nodeLabel }}</span>
    </div>
    <div class="unlock-grid">
      <article v-for="service in filtered" :key="service.id" class="unlock-card">
        <div class="unlock-card-top">
          <img
            v-if="logo(service.id) && !failedLogos[service.id]"
            class="unlock-logo"
            :src="logo(service.id)"
            alt=""
            width="28"
            height="28"
            @error="failedLogos[service.id] = true"
          />
          <span v-else class="unlock-logo unlock-logo-fallback" aria-hidden="true">{{
            t(service.name).slice(0, 1)
          }}</span>
          <BaseButton
            class="unlock-retry"
            :disabled="isRunning || disabled"
            :aria-label="t('unlock.retry', { name: t(service.name) })"
            @click="run([service.id], true)"
          >
            <RefreshCw :class="{ spin: busy.includes(service.id) }" :size="15" :stroke-width="1.8" />
          </BaseButton>
        </div>
        <strong>{{ t(service.name) }}</strong>
        <span class="unlock-status" :class="results[service.id]?.status || 'pending'"
          >{{ t(statusKey(service.id))
          }}<template v-if="results[service.id]?.region"> · {{ results[service.id].region }}</template></span
        >
      </article>
    </div>
    <p v-if="error || checkError" class="form-error" role="alert">{{ tx(checkError || error) }}</p>
  </section>
</template>

<style lang="scss" scoped>
  .unlock h2 {
    display: inline-flex;
    align-items: center;
  }
  .unlock-head,
  .unlock-tools,
  .unlock-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
  }
  .unlock-head button {
    flex: none;
    min-height: var(--control-height);
    padding: 0 var(--space-16);
  }
  .unlock-tools {
    margin-top: var(--space-14);
    min-width: 0;
  }
  .unlock-filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4);
  }
  .unlock-filters button {
    min-height: 30px;
    padding: var(--space-4) var(--space-12);
    border: 0;
    border-radius: var(--radius-field);
    background: transparent;
    color: var(--muted);
  }
  .unlock-filters button.chosen {
    background: var(--pill-bg);
    color: var(--text);
    font-weight: 600;
  }
  .unlock-node {
    min-width: 0;
    color: var(--muted);
    font-size: var(--font-body);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .unlock-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-12);
    margin-top: var(--space-14);
  }
  .unlock-card {
    min-width: 0;
    padding: var(--space-14) var(--space-14) var(--space-12);
    border-radius: var(--radius-field);
    background: var(--surface);
  }
  .unlock-card-top {
    color: var(--muted);
  }
  .unlock-logo {
    display: block;
    flex: 0 0 28px;
    width: 28px;
    height: 28px;
    object-fit: contain;
  }
  .unlock-logo-fallback {
    display: grid;
    place-items: center;
    border-radius: var(--radius-control);
    background: var(--pill-bg);
    color: var(--pill-text);
  }
  .unlock-retry {
    width: 28px;
    height: 28px;
    min-height: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--muted);
  }
  .unlock-card strong {
    display: block;
    margin-top: var(--space-14);
    font-size: var(--font-body);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .unlock-status {
    display: inline-block;
    max-width: 100%;
    margin-top: var(--space-8);
    padding: var(--space-2) var(--space-8);
    border-radius: var(--radius-field);
    background: var(--pill-bg);
    color: var(--pill-text);
    font-size: var(--font-body);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .unlock-status.available {
    background: var(--success-bg);
    color: var(--success);
  }
  .unlock-status.partial {
    background: var(--warn-bg);
    color: var(--warn);
  }
  .unlock-status.region_blocked,
  .unlock-status.unreachable {
    background: var(--danger-bg);
    color: var(--danger);
  }
  .unlock .form-error {
    margin-top: var(--space-12);
  }
  @media (max-width: 980px) {
    .unlock-tools {
      align-items: flex-start;
      flex-direction: column;
    }
    .unlock-node {
      white-space: normal;
    }
  }
  @media (max-width: 640px) {
    .unlock-grid {
      grid-template-columns: 1fr;
    }
    .unlock-head {
      align-items: flex-start;
      flex-wrap: wrap;
    }
  }
</style>
