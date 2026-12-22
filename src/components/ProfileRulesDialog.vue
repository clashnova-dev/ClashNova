<script setup lang="ts">
  // "Edit rules" dialog (entered from the rules page): structured add/edit/remove of the current external subscription's own route.rules.
  // The top row (type + content + proxy policy) adds/edits; the panel below lists custom rules (filterable, editable, deletable).
  // Only simple single-match rules are handled; complex rules are preserved as-is. Save validates and applies via saveExternalRules (replacing only route.rules).
  import { computed, ref } from "vue";
  import { Pencil, Trash2 } from "@lucide/vue";
  import { useApp } from "../composables/useApp";
  import BaseDialog from "./BaseDialog.vue";
  import BaseButton from "./ui/BaseButton.vue";
  import SelectMenu from "./ui/SelectMenu.vue";
  import {
    RULE_POLICIES,
    RULE_TYPES,
    ruleCode,
    openRuleEntries,
    saveRuleEntries,
    type RuleEntry,
    validRuleValue,
    type RulePolicy,
    type UiRule,
  } from "../lib/route-rules";

  const { t, tx, saveExternalRules } = useApp();
  const base = ref<InstanceType<typeof BaseDialog> | null>(null);
  const id = ref("");
  const rules = ref<UiRule[]>([]);
  const entries = ref<RuleEntry[]>([]);
  const preserved = computed(() => entries.value.filter(entry => !entry.editable));
  const filter = ref("");
  const error = ref("");
  const busy = ref(false);

  const draftType = ref<string>("domain_suffix");
  const draftValue = ref("");
  const draftPolicy = ref<RulePolicy>("direct");
  const editingId = ref<string | null>(null);
  const contentInvalid = ref(false);

  const typeOptions = computed(() =>
    RULE_TYPES.map(r => ({ value: r.key as string, label: `${t(r.nameKey as any)} (${r.code})` }))
  );
  const policyOptions = computed(() =>
    RULE_POLICIES.map(p => ({ value: p.value, label: `${t(p.nameKey as any)} (${p.code})` }))
  );
  const shown = computed(() => {
    const q = filter.value.trim().toLowerCase();
    return q
      ? rules.value.filter(r => r.value.toLowerCase().includes(q) || ruleCode(r.type).toLowerCase().includes(q))
      : rules.value;
  });

  function open(profile: { id: string; raw: string }) {
    id.value = profile.id;
    error.value = "";
    resetForm();
    filter.value = "";
    try {
      const config = JSON.parse(profile.raw);
      const list: unknown[] = Array.isArray(config?.route?.rules) ? config.route.rules : [];
      entries.value = openRuleEntries(list);
      rules.value = entries.value.flatMap(entry => (entry.editable ? [{ ...entry.editable }] : []));
    } catch {
      rules.value = [];
      entries.value = [];
      error.value = "error.subscriptionNotSingBox";
    }
    base.value?.open();
  }

  function resetForm() {
    draftType.value = "domain_suffix";
    draftValue.value = "";
    draftPolicy.value = "direct";
    editingId.value = null;
    contentInvalid.value = false;
  }

  function submitRule() {
    if (!validRuleValue(draftType.value, draftValue.value)) {
      contentInvalid.value = true;
      return;
    }
    const value = draftValue.value.trim();
    if (editingId.value) {
      rules.value = rules.value.map(r =>
        r.id === editingId.value ? { ...r, type: draftType.value, value, policy: draftPolicy.value } : r
      );
    } else {
      rules.value = [
        ...rules.value,
        { id: crypto.randomUUID(), type: draftType.value, value, policy: draftPolicy.value },
      ];
    }
    resetForm();
  }

  function editRule(rule: UiRule) {
    draftType.value = rule.type;
    draftValue.value = rule.value;
    draftPolicy.value = rule.policy;
    editingId.value = rule.id;
    contentInvalid.value = false;
  }
  function removeRule(ruleId: string) {
    rules.value = rules.value.filter(r => r.id !== ruleId);
    if (editingId.value === ruleId) resetForm();
  }
  function close() {
    base.value?.close();
  }

  async function save() {
    if (busy.value) return;
    error.value = "";
    busy.value = true;
    try {
      const out = saveRuleEntries(entries.value, rules.value);
      await saveExternalRules(id.value, JSON.stringify(out));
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
  <BaseDialog ref="base" size="lg" :title="t('rules.edit')" @close="error = ''">
    <div class="re-body">
      <p class="re-hint">{{ t("rules.editHint") }}</p>
      <form class="re-form" @submit.prevent="submitRule">
        <label class="re-field"
          ><span>{{ t("rules.fieldType") }}</span
          ><SelectMenu v-model="draftType" :label="t('rules.fieldType')" :options="typeOptions"
        /></label>
        <label class="re-field"
          ><span>{{ t("rules.fieldContent") }}</span
          ><input
            v-model="draftValue"
            class="re-input"
            :class="{ invalid: contentInvalid }"
            placeholder="example.com"
            @input="contentInvalid = false"
        /></label>
        <label class="re-field"
          ><span>{{ t("rules.fieldPolicy") }}</span
          ><SelectMenu v-model="draftPolicy" :label="t('rules.fieldPolicy')" :options="policyOptions"
        /></label>
        <p v-if="contentInvalid" class="re-invalid">{{ t("rules.contentInvalid") }}</p>
        <div class="re-form-actions">
          <BaseButton v-if="editingId" class="re-cancel-edit" @click="resetForm">
            {{ t("rules.cancelEdit") }}
          </BaseButton>
          <BaseButton type="submit" variant="primary" class="re-add">
            {{ editingId ? t("rules.updateRule") : t("rules.addRule") }}
          </BaseButton>
        </div>
      </form>
      <div class="re-list-wrap">
        <input v-model="filter" class="re-filter" type="text" :placeholder="t('rules.filter')" />
        <div class="re-list">
          <div v-for="rule in shown" :key="rule.id" class="re-row" :class="{ editing: rule.id === editingId }">
            <div class="re-row-meta">
              <span class="re-row-value" :title="rule.value">{{ rule.value }}</span><span class="re-row-badge">{{
                ruleCode(rule.type)
              }}</span>
            </div>
            <BaseButton
              variant="icon"
              class="re-row-btn"
              :aria-label="t('common.edit')"
              :title="t('common.edit')"
              @click="editRule(rule)"
            >
              <Pencil :size="15" />
            </BaseButton>
            <BaseButton
              variant="icon"
              class="re-row-btn re-row-del"
              :aria-label="t('rules.deleteRule')"
              :title="t('rules.deleteRule')"
              @click="removeRule(rule.id)"
            >
              <Trash2 :size="15" />
            </BaseButton>
          </div>
          <p v-if="!shown.length" class="re-empty">{{ t("rules.editEmpty") }}</p>
        </div>
      </div>
    </div>
    <p v-if="error" class="form-error re-error" role="alert">{{ tx(error) }}</p>
    <template #footer>
      <span class="re-count">{{ t("rules.count", { count: rules.length }) }}</span>
      <BaseButton :disabled="busy" @click="close">{{ t("common.cancel") }}</BaseButton>
      <BaseButton variant="primary" :disabled="busy" @click="save">
        {{ busy ? t("connections.generating") : t("lan.save") }}
      </BaseButton>
    </template>
  </BaseDialog>
</template>

<style lang="scss" scoped>
  .re-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
  }
  .re-hint {
    margin: 0;
    color: var(--muted);
    font-size: var(--font-body);
    line-height: 1.5;
  }
  .re-form {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr) minmax(0, 1.05fr) auto;
    gap: var(--space-12);
    align-items: end;
  }
  .re-field {
    display: grid;
    gap: 7px;
    min-width: 0;
    font-size: var(--font-body);
    font-weight: 550;
  }
  .re-field > span {
    color: var(--strong);
  }
  .re-field :deep(.select-menu) {
    width: 100%;
    min-width: 0;
  }
  .re-input {
    width: 100%;
    height: var(--control-height);
    min-height: var(--control-height);
    padding: 0 var(--space-12);
    border: 1px solid var(--border);
    border-radius: var(--radius-field);
    background: var(--bg);
    color: var(--text);
    font-size: var(--font-body);
    font-weight: 400;
  }
  .re-input.invalid {
    border-color: var(--danger);
  }
  .re-invalid {
    grid-column: 1 / -1;
    margin: 0;
    color: var(--danger);
    font-size: var(--font-caption);
  }
  .re-form-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-10);
  }
  .re-cancel-edit,
  .re-add {
    min-height: var(--control-height);
  }
  .re-add {
    padding: 0 var(--space-18);
  }
  .re-list-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 180px;
    padding: var(--space-10);
    border: 1px solid var(--border);
    border-radius: var(--radius-field);
    background: var(--bg);
  }
  .re-filter {
    flex: none;
    width: 100%;
    height: var(--control-height);
    min-height: var(--control-height);
    padding: 0 var(--space-12);
    border: 1px solid var(--border);
    border-radius: var(--radius-field);
    background: var(--bg);
    color: var(--text);
    font-size: var(--font-body);
  }
  .re-list {
    flex: 1;
    min-height: 0;
    margin-top: var(--space-10);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar) transparent;
  }
  .re-row {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    padding: 9px var(--space-10) 9px var(--space-12);
    border-radius: var(--radius-field);
    background: var(--surface);
    border: 1px solid transparent;
  }
  .re-row.editing {
    border-color: var(--selected-border);
    background: var(--selected);
  }
  .re-row-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-8);
  }
  .re-row-value {
    font-size: var(--font-body);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .re-row-badge {
    flex: none;
    padding: var(--space-1) 7px;
    border: 1px solid var(--border);
    border-radius: var(--radius-control);
    color: var(--muted);
    font-size: var(--font-caption);
  }
  .re-row-btn {
    flex: none;
    width: 30px;
    min-height: 30px;
    padding: 7px;
    color: var(--muted);
  }
  .re-row-del:hover {
    color: var(--danger);
    background: var(--danger-bg);
  }
  .re-empty {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0;
    padding: var(--space-16);
    text-align: center;
    color: var(--muted);
    font-size: var(--font-body);
    line-height: 1.5;
  }
  .re-error {
    flex: none;
    margin: var(--space-12) 0 0;
  }
  .re-count {
    margin-right: auto;
    color: var(--muted);
    font-size: var(--font-body);
  }
  @media (max-width: 680px) {
    .re-form {
      grid-template-columns: 1fr;
    }
    .re-form-actions {
      justify-content: flex-start;
    }
  }
</style>
