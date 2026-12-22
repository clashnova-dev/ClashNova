<script setup lang="ts">
  import { ref, reactive, computed, onMounted } from "vue";
  import { useCustomRulesStore } from "../stores/custom-rules";
  import { useConnectionStore } from "../stores/connection";
  import { useCoreStore } from "../stores/core";
  import { useSubscriptionsStore } from "../stores/subscriptions";
  import { useI18nStore } from "../stores/i18n";
  import { confirmation } from "../lib/confirmation";
  import { type CustomRuleSet } from "../lib/custom-rule-sets";
  import BaseDialog from "./BaseDialog.vue";
  import BaseButton from "./ui/BaseButton.vue";
  import BaseInput from "./ui/BaseInput.vue";
  import ToggleSwitch from "./ui/ToggleSwitch.vue";
  import SelectMenu from "./ui/SelectMenu.vue";
  import EmptyState from "./ui/EmptyState.vue";
  import { Files, Plus } from "@lucide/vue";
  const store = useCustomRulesStore(),
    connection = useConnectionStore(),
    core = useCoreStore(),
    subs = useSubscriptionsStore(),
    { t, tx } = useI18nStore();
  const panel = ref<InstanceType<typeof BaseDialog> | null>(null),
    editor = ref<InstanceType<typeof BaseDialog> | null>(null);
  const error = ref(""),
    action = ref(false),
    editing = ref("");
  const draft = reactive({
    name: "",
    url: "",
    mode: "route" as "route" | "replace",
    target: "direct",
    intervalHours: 0,
    viaProxy: false,
  });
  const asset = ref<Pick<CustomRuleSet, "source" | "size" | "digest" | "rules"> | null>(null);
  const config = computed(() => {
    try {
      return subs.rawProfile ? JSON.parse(connection.buildProfileConfig([])) : {};
    } catch {
      return {};
    }
  });
  const destinations = computed(() => [
    { value: "direct", label: t("customRules.direct") },
    { value: "select", label: t("customRules.proxyTarget") },
    { value: "reject", label: t("customRules.block") },
    ...(config.value.outbounds ?? [])
      .filter(
        (x: any) =>
          !["direct", "select", "block", "dns"].includes(x.tag) &&
          ["selector", "urltest", "clash-url-test", "clash-fallback", "clash-load-balance"].includes(x.type)
      )
      .map((x: any) => ({ value: x.tag, label: x.tag })),
  ]);
  const replacements = computed(() =>
    (config.value.route?.rule_set ?? []).map((x: any) => ({ value: x.tag, label: x.tag }))
  );
  const targets = computed(() => {
    const values = draft.mode === "replace" ? replacements.value : destinations.value;
    return values.some((x: any) => x.value === draft.target)
      ? values
      : [{ value: draft.target, label: draft.target }, ...values];
  });
  const locked = computed(() => action.value || store.working || core.busy);
  onMounted(() => {
    void store.load().catch(e => {
      error.value = e instanceof Error ? e.message : String(e);
    });
  });
  function open() {
    error.value = "";
    panel.value?.open();
  }
  function edit(entry?: CustomRuleSet) {
    editing.value = entry?.id ?? "";
    asset.value = entry ?? null;
    Object.assign(draft, {
      name: entry?.name ?? "",
      url: entry?.remote ? entry.source : "",
      mode: entry?.mode ?? "route",
      target: entry?.target ?? "direct",
      intervalHours: entry?.intervalHours ?? 0,
      viaProxy: entry?.viaProxy ?? false,
    });
    error.value = "";
    editor.value?.open();
  }
  async function run(task: () => Promise<void>) {
    if (locked.value) return;
    action.value = true;
    error.value = "";
    try {
      await task();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      action.value = false;
    }
  }
  async function pick() {
    await run(async () => {
      const result = await store.importFile();
      if (result) {
        asset.value = result;
        draft.url = "";
        if (!draft.name) draft.name = result.source;
      }
    });
  }
  async function save() {
    await run(async () => {
      if (!draft.name.trim()) throw new Error("customRules.name");
      let data = asset.value;
      if (draft.url && (draft.url !== data?.source || !editing.value))
        data = await store.importFile(draft.url, draft.viaProxy);
      if (!data) throw new Error("customRules.invalidFile");
      const previous = store.entries.find(x => x.id === editing.value);
      const next: CustomRuleSet = {
        ...data,
        id: editing.value || crypto.randomUUID(),
        name: draft.name.trim(),
        enabled: previous?.enabled ?? true,
        remote: !!draft.url,
        source: draft.url || data.source,
        mode: draft.mode,
        target: draft.target,
        intervalHours: draft.url ? draft.intervalHours : 0,
        viaProxy: draft.viaProxy,
        updatedAt: previous?.digest === data.digest ? previous.updatedAt : Date.now(),
      };
      await store.save(previous ? store.entries.map(x => (x.id === previous.id ? next : x)) : [...store.entries, next]);
      editor.value?.close();
    });
  }
  async function remove(entry: CustomRuleSet) {
    if (
      await confirmation.request({
        title: "customRules.remove",
        body: "customRules.deleteBody",
        confirmLabel: "customRules.remove",
      })
    )
      await run(() => store.save(store.entries.filter(x => x.id !== entry.id)));
  }
  function inactive(entry: CustomRuleSet) {
    return entry.mode === "replace"
      ? !replacements.value.some((x: any) => x.value === entry.target)
      : !destinations.value.some(x => x.value === entry.target);
  }
  defineExpose({ open });
</script>
<template>
  <BaseDialog ref="panel" :title="t('customRules.title')" size="lg">
    <div class="custom-rules__head">
      <p>{{ t("customRules.priority") }}</p>
      <BaseButton :disabled="locked" @click="edit()"><Plus :size="15" />{{ t("customRules.add") }}</BaseButton>
    </div>
    <p v-if="error || store.error" class="form-error" role="alert">{{ tx(error || store.error) }}</p>
    <EmptyState v-if="!store.entries.length" :title="t('customRules.empty')" :icon="Files" />
    <div class="custom-rules__list">
      <article v-for="entry in store.entries" :key="entry.id" class="custom-rules__item">
        <div class="custom-rules__head">
          <strong>{{ entry.name }}</strong><ToggleSwitch
            :model-value="entry.enabled"
            :label="t('customRules.enabled')"
            :disabled="locked"
            @update:model-value="
              v => run(() => store.save(store.entries.map(x => (x.id === entry.id ? { ...x, enabled: v } : x))))
            "
          />
        </div>
        <p class="custom-rules__source" :title="entry.source">{{ t("customRules.source") }}: {{ entry.source }}</p>
        <p>{{ entry.mode === "replace" ? t("customRules.replace") : t("customRules.route") }} · {{ entry.target }}</p>
        <p>
          {{ t("customRules.size") }}: {{ (entry.size / 1024).toFixed(1) }} KiB · {{ t("customRules.updated") }}:
          {{ new Date(entry.updatedAt).toLocaleString() }}
        </p>
        <p v-if="entry.enabled && inactive(entry)" role="status">{{ t("customRules.noTarget") }}</p>
        <div class="custom-rules__actions">
          <BaseButton :disabled="locked" @click="edit(entry)">{{ t("customRules.edit") }}</BaseButton><BaseButton
            v-if="entry.remote"
            :disabled="locked"
            @click="run(() => store.refresh(entry.id))"
            >{{ t("customRules.refresh") }}</BaseButton
          ><BaseButton :disabled="locked" @click="remove(entry)">{{
            entry.mode === "replace" ? t("customRules.reset") : t("customRules.remove")
          }}</BaseButton>
        </div>
      </article>
    </div>
  </BaseDialog>
  <BaseDialog ref="editor" :title="t(editing ? 'customRules.edit' : 'customRules.add')" size="md">
    <form id="custom-rule-editor" class="custom-rules__form" @submit.prevent="save">
      <fieldset :disabled="locked">
        <BaseInput :label="t('customRules.name')" v-model="draft.name" required maxlength="100" />
        <BaseInput
          :label="t('customRules.url')"
          v-model.trim="draft.url"
          type="url"
          placeholder="https://…/rules.srs"
        />
        <div class="custom-rules__head">
          <BaseButton @click="pick">{{ t("customRules.file") }}</BaseButton><span v-if="asset && !draft.url">{{
            asset.source
          }}</span>
        </div>
        <label
          >{{ t("customRules.mode")
          }}<SelectMenu
            v-model="draft.mode"
            :label="t('customRules.mode')"
            :options="[
              { value: 'route', label: t('customRules.route') },
              { value: 'replace', label: t('customRules.replace') },
            ]"
            @update:model-value="draft.target = draft.mode === 'replace' ? (replacements[0]?.value ?? '') : 'direct'"
        /></label>
        <label
          >{{ t("customRules.target")
          }}<SelectMenu v-model="draft.target" :label="t('customRules.target')" :options="targets"
        /></label>
        <template v-if="draft.url"
          ><BaseInput
            :label="t('customRules.interval')"
            v-model.number="draft.intervalHours"
            type="number"
            min="0"
            max="720"
            required /><label class="custom-rules__head"
            >{{ t("customRules.proxy")
            }}<ToggleSwitch v-model="draft.viaProxy" :label="t('customRules.proxy')" /></label
        ></template>
        <p v-if="error" class="form-error" role="alert">{{ tx(error) }}</p>
      </fieldset>
    </form>
    <template #footer
      ><BaseButton type="submit" form="custom-rule-editor" variant="primary" :disabled="locked || !draft.target">{{
        t("customRules.save")
      }}</BaseButton></template
    >
  </BaseDialog>
</template>
<style scoped lang="scss">
  .custom-rules__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
  }
  .custom-rules__head p {
    flex: 1;
  }
  p {
    color: var(--muted);
    font-size: var(--font-caption);
    margin: var(--space-8) 0;
  }
  .custom-rules__list {
    display: grid;
    gap: var(--space-12);
    max-height: 55vh;
    overflow: auto;
  }
  .custom-rules__item {
    padding: var(--space-12);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
  }
  .custom-rules__source {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .custom-rules__actions {
    display: flex;
    gap: var(--space-8);
    flex-wrap: wrap;
  }
  .custom-rules__form fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
    display: grid;
    gap: var(--space-12);
  }
  .custom-rules__form label {
    display: grid;
    gap: var(--space-8);
  }
  .custom-rules__form {
    flex: none;
  }
</style>
