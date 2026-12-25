<script setup lang="ts">
  withDefaults(defineProps<{ before?: number; after?: number; columns: number; label: string; rowCount?: number }>(), {
    before: 0,
    after: 0,
  });
</script>
<template>
  <table class="data-table" :aria-label="label" :aria-rowcount="rowCount">
    <slot name="columns" />
    <thead>
      <slot name="head" />
    </thead>
    <tbody>
      <tr v-if="before" aria-hidden="true" class="data-table__spacer">
        <td :colspan="columns" :style="{ height: `${before}px` }" />
      </tr>
      <slot />
      <tr v-if="after" aria-hidden="true" class="data-table__spacer">
        <td :colspan="columns" :style="{ height: `${after}px` }" />
      </tr>
    </tbody>
  </table>
</template>
<style scoped lang="scss">
  .data-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: var(--font-body);
  }
  .data-table__spacer > td {
    padding: 0 !important;
    border: 0 !important;
  }
</style>
