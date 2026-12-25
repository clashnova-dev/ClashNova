<script setup lang="ts">
  import { computed, ref } from "vue";
  import { SlidersHorizontal } from "@lucide/vue";
  import { useApp } from "../composables/useApp";
  import { useSubscriptionsStore } from "../stores/subscriptions";
  import { canEditTls, type TlsOptions } from "../lib/node-tls";
  import BaseDialog from "./BaseDialog.vue";
  import BaseButton from "./ui/BaseButton.vue";
  import BaseInput from "./ui/BaseInput.vue";
  import SelectMenu from "./ui/SelectMenu.vue";

  const { t, tx, currentExternal, selectedNode, profileKind, busy, testing } = useApp();
  const store = useSubscriptionsStore();
  const base = ref<InstanceType<typeof BaseDialog> | null>(null);
  const nodes = computed(() =>
    profileKind.value === "external" && currentExternal.value
      ? (JSON.parse(currentExternal.value.raw).outbounds.filter(canEditTls) as {
          tag: string;
          transport?: { type: string };
        }[])
      : []
  );
  const tag = ref("");
  const id = ref("");
  const draft = ref<TlsOptions>({});
  const error = ref("");
  const ws = computed(() => nodes.value.find(n => n.tag === tag.value)?.transport?.type === "ws");
  const fields = computed(
    () =>
      [
        {
          key: "fingerprint",
          label: t("tls.fingerprint"),
          values: ["unsafe", "chrome", "firefox", "safari", "edge", "ios", "android"],
        },
        { key: "fragment", label: t("tls.fragment"), values: ["off", "fragment", "record_fragment"] },
        { key: "min", label: t("tls.min"), values: ["1.2", "1.3"] },
        { key: "max", label: t("tls.max"), values: ["1.2", "1.3"] },
      ] as const
  );
  function select(value: string) {
    tag.value = value;
    draft.value = { ...currentExternal.value?.tlsOverrides?.[value] };
    error.value = "";
  }
  function open() {
    id.value = currentExternal.value!.id;
    select(nodes.value.find(n => n.tag === selectedNode.value)?.tag ?? nodes.value[0].tag);
    base.value?.open();
  }
  async function save(reset = false) {
    if (busy.value) return;
    try {
      const options = Object.fromEntries(
        Object.entries(draft.value)
          .map(([k, v]) => [k, v.trim()])
          .filter(([, v]) => v)
      );
      await store.saveNodeTls(id.value, tag.value, reset ? {} : options);
      base.value?.close();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  }
</script>

<template>
  <BaseButton
    v-if="nodes.length"
    variant="icon"
    :disabled="busy || testing"
    :title="t('tls.title')"
    :aria-label="t('tls.title')"
    @click="open"
    ><SlidersHorizontal :size="17"
  /></BaseButton>
  <BaseDialog ref="base" size="sm" :title="t('tls.title')">
    <form class="profile-form" @submit.prevent="save()">
      <SelectMenu
        :model-value="tag"
        :label="t('chain.node')"
        :options="nodes.map(n => ({ label: n.tag, value: n.tag }))"
        @update:model-value="select"
      />
      <div v-for="field in fields" :key="field.key" class="setting-row">
        <span>{{ field.label }}</span>
        <SelectMenu
          :model-value="draft[field.key] ?? ''"
          :label="field.label"
          :options="
            ['', ...field.values].map(value => ({
              value,
              label: !value
                ? t('tls.inherit')
                : value === 'off'
                  ? t('tls.off')
                  : value === 'unsafe'
                    ? 'Native (unsafe)'
                    : value,
            }))
          "
          @update:model-value="draft[field.key] = $event"
        />
      </div>
      <BaseInput v-model="draft.suites" :label="t('tls.suites')" :placeholder="t('tls.inherit')" />
      <BaseInput v-model="draft.alpn" label="ALPN" :placeholder="t('tls.inherit')" />
      <BaseInput
        v-if="ws"
        v-model="draft.early"
        label="WS Early Data (B)"
        type="number"
        min="0"
        max="65535"
        :placeholder="t('tls.inherit')"
      />
      <p v-if="error" role="alert" class="form-error">{{ tx(error) }}</p>
      <small>{{ t("tls.next") }}</small>
      <div class="dialog-actions">
        <BaseButton :disabled="busy" @click="save(true)">{{ t("tls.reset") }}</BaseButton>
        <BaseButton type="submit" variant="primary" :disabled="busy">{{ t("lan.save") }}</BaseButton>
      </div>
    </form>
  </BaseDialog>
</template>
