<script setup lang="ts">
  import type { Component } from "vue";
  import BaseButton from "./BaseButton.vue";
  import icon from "../../assets/icon/favicon.png";
  defineProps<{
    modelValue: string;
    items: { key: string; label: string; icon: Component }[];
    mac: boolean;
  }>();
  const emit = defineEmits<{ "update:modelValue": [value: string] }>();
</script>
<template>
  <aside class="nav">
    <div v-if="mac" class="mac-traffic-space" data-tauri-drag-region aria-hidden="true" />
    <div class="logo" data-tauri-drag-region>
      <img class="logo-img" :src="icon" alt="" /><span><strong>ClashNova</strong></span>
    </div>
    <nav class="nav__items" aria-label="ClashNova">
      <BaseButton
        v-for="item in items"
        :key="item.key"
        class="nav__item"
        :class="{ on: modelValue === item.key || (item.key === 'settings' && modelValue === 'help') }"
        :aria-current="modelValue === item.key ? 'page' : undefined"
        :aria-label="item.label"
        :title="item.label"
        @click="emit('update:modelValue', item.key)"
      >
        <component :is="item.icon" class="nav-glyph" :size="22" :stroke-width="1.75" aria-hidden="true" /><span
          class="nav-label"
          >{{ item.label }}</span
        >
      </BaseButton>
    </nav>
  </aside>
</template>
