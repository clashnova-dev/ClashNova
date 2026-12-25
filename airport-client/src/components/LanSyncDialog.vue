<template>
  <dialog
    ref="dialog"
    class="subscription-dialog"
    aria-labelledby="lan-sync-title"
    @close="onClose"
    @click="$event.target === dialog && close()"
  >
    <div class="dialog-heading">
      <h2 id="lan-sync-title">{{ t("lan.sync") }}</h2>
      <BaseButton variant="icon" :aria-label="t('common.close')" @click="close"><X :size="20" /></BaseButton>
    </div>
    <div v-if="devices.length" class="lan-sync-list">
      <div v-for="d in devices" :key="d.fingerprint" class="lan-sync-row">
        <span class="lan-sync-meta"
          ><strong>{{ d.alias }}</strong
          ><small>{{ d.address }}</small></span
        >
        <BaseButton variant="primary" :disabled="!!syncing" @click="pull(d.fingerprint)">
          {{ syncing === d.fingerprint ? t("lan.syncing") : t("lan.syncAction") }}
        </BaseButton>
      </div>
    </div>
    <EmptyState v-else :icon="Inbox" :title="t('lan.syncNoDevices')" />
  </dialog>
</template>
<script setup lang="ts">
  import { openDialog } from "../lib/dialog-focus";
  import { ref, onBeforeUnmount } from "vue";
  import { useApp } from "../composables/useApp";
  import { useSubscriptionsStore } from "../stores/subscriptions";
  import BaseButton from "./ui/BaseButton.vue";
  import EmptyState from "./ui/EmptyState.vue";
  import { Inbox, X } from "@lucide/vue";
  import { notifications } from "../lib/notifications";
  import type { LanDiscoveredDevice } from "../lib/lan-transfer";

  // The puller's dialog: it lists the LAN devices, and Sync pulls that device's config and merges
  // it into this machine's.
  const { t, tx, bridge } = useApp();
  const subs = useSubscriptionsStore();
  const dialog = ref<HTMLDialogElement | null>(null);
  const devices = ref<LanDiscoveredDevice[]>([]);
  const syncing = ref("");
  let stop: (() => void) | null = null;

  async function open() {
    const b = await bridge();
    try {
      await b.lan.start();
    } catch {
      /* already running */
    }
    // Subscribe to device changes before triggering the refresh: lanRefreshDevices only has the
    // backend announce again, and the device list comes back through the onLanDevices event, since
    // the call itself returns void.
    stop?.();
    stop = await b.lan.onDevices(list => {
      devices.value = list;
    });
    try {
      await b.lan.refreshDevices();
    } catch {
      /* ignore */
    }
    void b.lan.scanSubnet().catch(() => {});
    openDialog(dialog.value);
  }
  function close() {
    dialog.value?.close();
  }
  function onClose() {
    stop?.();
    stop = null;
  }
  async function pull(fp: string) {
    if (syncing.value) return;
    syncing.value = fp;
    try {
      const payload = await (await bridge()).lan.syncPull(fp);
      const count = await subs.applyLanSyncPayload(payload);
      notifications.show({ body: t("lan.synced", { count }), kind: "success", native: false });
      close();
    } catch (e) {
      const key = e instanceof Error ? e.message : String(e);
      const body = key === "native.lanRejected" ? t("lan.syncRejected") : tx(key);
      notifications.show({ body, kind: "error", native: false });
    } finally {
      syncing.value = "";
    }
  }
  onBeforeUnmount(() => stop?.());
  defineExpose({ open });
</script>
<style scoped lang="scss">
  .lan-sync-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    margin-top: var(--space-16);
    max-height: 360px;
    overflow-y: auto;
  }
  .lan-sync-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
    padding: var(--space-10) var(--space-12);
    border: 1px solid var(--border, rgba(127, 127, 127, 0.2));
    border-radius: var(--radius-field);
  }
  .lan-sync-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    strong {
      font-size: var(--font-body);
    }
    small {
      color: var(--muted, var(--muted));
      font-size: var(--font-caption);
    }
  }
</style>
