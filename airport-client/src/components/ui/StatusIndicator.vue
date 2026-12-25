<script setup lang="ts">
  withDefaults(defineProps<{ label: string; tone?: string; busy?: boolean }>(), { tone: "idle", busy: false });
</script>
<template>
  <span class="pill status-chip" :class="tone" role="status" :aria-busy="busy">
    <span class="status-dot" aria-hidden="true" /><span>{{ label }}</span>
  </span>
</template>
