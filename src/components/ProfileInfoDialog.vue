<script setup lang="ts">
  // "Edit info" dialog: changes a local subscription's name, source URL and auto-update period. Renaming or re-timing takes effect immediately; changing the source URL re-fetches the subscription.
  import { nextTick, ref } from "vue";
  import { useApp } from "../composables/useApp";
  import { autoUpdateOptions } from "../lib/auto-update-options";
  import BaseDialog from "./BaseDialog.vue";
  import BaseInput from "./ui/BaseInput.vue";
  import BaseButton from "./ui/BaseButton.vue";
  import SelectMenu from "./ui/SelectMenu.vue";
  import HelpTip from "./ui/HelpTip.vue";

  const { t, tx, saveExternalInfo } = useApp();
  const base = ref<InstanceType<typeof BaseDialog> | null>(null);
  const nameInput = ref<InstanceType<typeof BaseInput> | null>(null);
  const id = ref("");
  const name = ref("");
  const url = ref("");
  // SelectMenu options are strings; the profile keeps the period as a number of hours (0 = off).
  const autoUpdate = ref("0");
  const error = ref("");
  const busy = ref(false);

  function open(profile: { id: string; name: string; url: string; autoUpdateHours?: number }) {
    id.value = profile.id;
    name.value = profile.name;
    url.value = profile.url;
    autoUpdate.value = String(profile.autoUpdateHours || 0);
    error.value = "";
    base.value?.open();
    nextTick(() => nameInput.value?.focus());
  }
  function close() {
    base.value?.close();
  }

  async function save() {
    if (busy.value) return;
    error.value = "";
    busy.value = true;
    try {
      await saveExternalInfo(id.value, name.value, url.value, Number(autoUpdate.value) || 0);
      base.value?.close();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      busy.value = false;
    }
  }

  defineExpose({ open });
</script>

<template>
  <BaseDialog ref="base" size="sm" :title="t('subscriptions.editInfoTitle')" @close="error = ''">
    <form class="profile-form" @submit.prevent="save">
      <BaseInput
        ref="nameInput"
        v-model.trim="name"
        :label="t('app.subscriptionName')"
        :disabled="busy"
        :placeholder="t('app.forExampleEveryday')"
        maxlength="80"
        required
      />
      <BaseInput
        v-model.trim="url"
        :label="t('app.subscriptionUrl')"
        :disabled="busy"
        type="url"
        placeholder="https://example.com/subscribe"
      />
      <!-- Without a URL there is nothing to re-download on a schedule. -->
      <div v-if="url" class="setting-row">
        <span>{{ t("subscriptions.autoUpdate") }}<HelpTip :text="t('subscriptions.autoUpdateHelp')" /></span
        ><SelectMenu
          v-model="autoUpdate"
          :disabled="busy"
          :label="t('subscriptions.autoUpdate')"
          :options="autoUpdateOptions(t)"
        />
      </div>
      <p v-if="error" class="form-error" role="alert">{{ tx(error) }}</p>
      <div class="dialog-actions">
        <BaseButton :disabled="busy" @click="close">{{ t("common.cancel") }}</BaseButton>
        <BaseButton variant="primary" type="submit" :disabled="busy || !name">
          {{ busy ? t("connections.generating") : t("lan.save") }}
        </BaseButton>
      </div>
    </form>
  </BaseDialog>
</template>
