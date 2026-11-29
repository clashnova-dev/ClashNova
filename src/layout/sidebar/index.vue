<script setup lang="ts">
  import { computed } from "vue";
  import { useApp } from "../../composables/useApp";
  import SidebarNav from "../../components/ui/SidebarNav.vue";
  const { isMac, navigation, tab, tx } = useApp();
  function select(value: string) {
    tab.value = value as typeof tab.value;
  }
  const items = computed(() => navigation.value.map(item => ({ ...item, label: tx(item.label) })));
</script>
<template>
  <SidebarNav :model-value="tab" :items="items" :mac="isMac" @update:model-value="select($event)" />
</template>
