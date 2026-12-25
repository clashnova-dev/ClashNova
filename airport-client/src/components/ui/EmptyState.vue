<script setup lang="ts">
  import type { Component } from "vue";
  defineProps<{ title: string; description?: string; icon?: Component }>();
</script>
<template>
  <div class="empty-state" role="status">
    <component :is="icon" v-if="icon" :size="24" :stroke-width="1.75" aria-hidden="true" />
    <strong class="empty-state__title">{{ title }}</strong>
    <p v-if="description" class="empty-state__description">{{ description }}</p>
    <slot />
  </div>
</template>
<style scoped lang="scss">
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-12);
    padding: var(--space-32) var(--space-16);
    color: var(--muted);
    text-align: center;
  }
  .empty-state__title {
    font-size: var(--font-body);
    font-weight: 500;
  }
  .empty-state__description {
    max-width: 48ch;
    margin: 0;
    font-size: var(--font-caption);
  }
</style>
