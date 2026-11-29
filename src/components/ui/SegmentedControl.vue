<script setup lang="ts">
  import type { Component } from "vue";
  const props = defineProps<{
    modelValue: string;
    label: string;
    options: readonly { value: string; label: string; icon?: Component; disabled?: boolean }[];
    disabled?: boolean;
  }>();
  const emit = defineEmits<{ "update:modelValue": [value: string] }>();
  function navigate(event: KeyboardEvent, index: number) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || props.disabled) return;
    event.preventDefault();
    const available = props.options.map((option, i) => ({ ...option, index: i })).filter(option => !option.disabled);
    if (!available.length) return;
    const current = available.findIndex(option => option.index === index);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? available.length - 1
          : (current + (event.key === "ArrowLeft" ? -1 : 1) + available.length) % available.length;
    emit("update:modelValue", available[next].value);
    (event.currentTarget as HTMLElement).parentElement
      ?.querySelectorAll<HTMLButtonElement>("button")
      [available[next].index]?.focus();
  }
</script>
<template>
  <div class="segmented-control" role="group" :aria-label="label">
    <button
      v-for="(option, index) in options"
      :key="option.value"
      type="button"
      class="segmented-control__item"
      :class="{ 'segmented-control__item--active': modelValue === option.value }"
      :aria-pressed="modelValue === option.value"
      :disabled="disabled || option.disabled"
      @click="emit('update:modelValue', option.value)"
      @keydown="navigate($event, index)"
    >
      <component :is="option.icon" v-if="option.icon" :size="16" aria-hidden="true" />{{ option.label }}
    </button>
  </div>
</template>
<style scoped lang="scss">
  .segmented-control {
    display: inline-flex;
    align-items: stretch;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-field);
    background: var(--seg-bg);
    min-width: 0;
  }
  .segmented-control__item {
    min-height: 26px;
    padding: 0 var(--space-10);
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    font-size: var(--font-body);
    white-space: nowrap;
    color: var(--muted);
  }
  .segmented-control__item--active,
  .segmented-control__item--active:hover:not(:disabled) {
    background: var(--seg-active);
    color: var(--text);
    box-shadow: var(--shadow-control);
    font-weight: 600;
  }
</style>
