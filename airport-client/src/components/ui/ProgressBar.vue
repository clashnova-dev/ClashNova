<script setup lang="ts">
  import { computed } from "vue";
  const props = withDefaults(
    defineProps<{ value: number; max?: number; label: string; tone?: "normal" | "danger" }>(),
    { max: 100 }
  );
  const ratio = computed(() =>
    props.max > 0 && Number.isFinite(props.value) ? Math.max(0, Math.min(1, props.value / props.max)) : 0
  );
</script>
<template>
  <div
    class="progress-bar"
    :class="{ 'progress-bar--danger': tone === 'danger' }"
    role="progressbar"
    :aria-label="label"
    :aria-valuenow="value"
    :aria-valuemax="max"
    :aria-valuemin="0"
  >
    <span class="progress-bar__fill" :style="{ transform: `scaleX(${ratio})` }" />
  </div>
</template>
<style scoped lang="scss">
  .progress-bar {
    height: 6px;
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--seg-bg);
  }
  .progress-bar__fill {
    display: block;
    height: 100%;
    width: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform var(--motion-normal) ease-out;
  }
  .progress-bar--danger .progress-bar__fill {
    background: var(--danger);
  }
  @media (prefers-reduced-motion: reduce) {
    .progress-bar__fill {
      transition: none;
    }
  }
</style>
