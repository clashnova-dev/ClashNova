<script setup lang="ts">
  withDefaults(defineProps<{ as?: "section" | "article" | "div"; title?: string }>(), { as: "section" });
</script>
<template>
  <component :is="as" class="card">
    <header v-if="title || $slots.header" class="card__header">
      <slot name="header"
        ><h2>{{ title }}</h2></slot
      ><slot name="actions" />
    </header>
    <slot />
    <footer v-if="$slots.footer" class="card__footer"><slot name="footer" /></footer>
  </component>
</template>
<style scoped lang="scss">
  .card__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
    margin-bottom: var(--space-12);
  }
  .card__footer {
    margin-top: var(--space-12);
    color: var(--muted);
    font-size: var(--font-caption);
  }
</style>
