<script setup lang="ts">
  import { reactive, ref, onMounted } from "vue";
  import { storeToRefs } from "pinia";
  import { useUpdateStore } from "../../stores/update";
  import { useI18nStore } from "../../stores/i18n";
  import BaseButton from "../ui/BaseButton.vue";
  import BaseInput from "../ui/BaseInput.vue";
  import ToggleSwitch from "../ui/ToggleSwitch.vue";
  import { defaultUpdateSettings } from "../../lib/app-updates";
  const update = useUpdateStore(),
    { t, tx } = useI18nStore();
  const { settings, checkingUpdates, installingUpdate, updateOffer, updateStatus, downloaded, total, stage } =
    storeToRefs(update);
  const draft = reactive({ ...defaultUpdateSettings }),
    error = ref(""),
    saving = ref(false),
    ready = ref(false);
  onMounted(async () => {
    try {
      await update.load();
      Object.assign(draft, settings.value);
      ready.value = true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  });
  async function save() {
    if (!ready.value || saving.value || checkingUpdates.value || installingUpdate.value) return;
    saving.value = true;
    error.value = "";
    try {
      await update.saveSettings({ ...draft });
      update.updateStatus = "updates.saved";
    } catch (e) {
      Object.assign(draft, settings.value);
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      saving.value = false;
    }
  }
  function saveInterval(event: Event) {
    const input = event.target as HTMLInputElement;
    if (!input.value || !input.checkValidity()) {
      draft.intervalHours = settings.value.intervalHours;
      return;
    }
    void save();
  }
</script>
<template>
  <section class="settings-card">
    <div class="settings-head">
      <h2>{{ t("settings.appUpdates") }}</h2>
      <BaseButton :disabled="!ready || checkingUpdates || installingUpdate || saving" @click="update.checkUpdates()">{{
        t("settings.checkForUpdates")
      }}</BaseButton>
    </div>
    <fieldset class="update-settings" :disabled="!ready || checkingUpdates || installingUpdate || saving">
      <label class="setting-row"
        ><span>{{ t("updates.automatic") }}</span
        ><ToggleSwitch v-model="draft.automatic" :label="t('updates.automatic')" @update:model-value="save"
      /></label>
      <div class="setting-row">
        <span>{{ t("updates.interval") }}</span><BaseInput
          class="update-settings__interval"
          :aria-label="t('updates.interval')"
          v-model.number="draft.intervalHours"
          type="number"
          min="1"
          max="168"
          @change="saveInterval"
        />
      </div>
      <label class="setting-row"
        ><span>{{ t("updates.proxy") }}</span
        ><ToggleSwitch v-model="draft.viaProxy" :label="t('updates.proxy')" @update:model-value="save"
      /></label>
    </fieldset>
    <p v-if="error" class="form-error" role="alert">{{ tx(error) }}</p>
    <p v-if="updateStatus" class="settings-note" role="status">{{ tx(updateStatus) }}</p>
    <div v-if="updateOffer" class="update-item">
      <span
        >{{ t("settings.updateAvailable", { version: updateOffer.version })
        }}<small class="setting-description">{{ updateOffer.notes }}</small></span
      ><BaseButton variant="primary" :disabled="installingUpdate || checkingUpdates" @click="update.installUpdate">{{
        t("settings.installUpdate")
      }}</BaseButton>
    </div>
    <div v-if="stage === 'download'" class="update-settings__progress" role="status">
      <span
        >{{ t("updates.downloading") }} · {{ (downloaded / 1048576).toFixed(1) }} MiB<span v-if="total">
          / {{ (total / 1048576).toFixed(1) }} MiB</span
        ></span
      ><progress :value="total ? downloaded : undefined" :max="total || 1" />
    </div>
  </section>
</template>
<style scoped lang="scss">
  .update-settings {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .update-settings__interval {
    width: 80px;
  }
  .update-settings__progress {
    display: grid;
    gap: var(--space-8);
    margin-top: var(--space-12);
  }
  progress {
    width: 100%;
    height: 8px;
    accent-color: var(--accent);
  }
</style>
