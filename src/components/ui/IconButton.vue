<script setup lang="ts">
  import BaseButton from "./BaseButton.vue";
  defineProps<{ label: string }>();
</script>
<template>
  <BaseButton variant="icon" :aria-label="label" :title="label"><slot /></BaseButton>
</template>
