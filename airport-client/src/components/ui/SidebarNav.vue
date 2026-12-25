<script setup lang="ts">
  import { ref, watch, onMounted, onBeforeUnmount, type Component } from "vue";
  import BaseButton from "./BaseButton.vue";
  import icon from "../../assets/icon/favicon.png";
  const props = defineProps<{
    modelValue: string;
    items: { key: string; label: string; icon: Component }[];
    mac: boolean;
  }>();
  const nav = ref<HTMLElement>();
  let frame = 0;
  let mounted = false;
  let observer: ResizeObserver;

  function fitLabels() {
    const labels = Array.from(nav.value?.querySelectorAll<HTMLElement>(".nav-label") ?? []);
    // Restore the design font size before measuring, so switching back to shorter text can grow
    // again. The fit goes by the real glyph widths, which differ by language and by the selected
    // state's weight.
    for (const label of labels) label.style.removeProperty("font-size");
    // A system font's glyph widths do not scale strictly with the font size, so a bounded
    // correction follows the batch measurement; otherwise an ellipsis still shows.
    for (let pass = 0; pass < 3; pass++) {
      const sizes = labels.map(label => {
        const style = getComputedStyle(label);
        const available = label.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const range = document.createRange();
        range.selectNodeContents(label);
        const width = range.getBoundingClientRect().width;
        const size = parseFloat(style.fontSize);
        return available > 0 && width > available
          ? Math.max(0.1, Math.floor(((size * (available - 0.5)) / width) * 10) / 10)
          : null;
      });
      if (sizes.every(size => size === null)) break;
      labels.forEach((label, index) => {
        if (sizes[index] !== null) label.style.fontSize = `${sizes[index]}px`;
      });
    }
  }
  function scheduleFit() {
    if (!mounted) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fitLabels);
  }
  watch(() => [props.modelValue, ...props.items.map(item => item.label)], scheduleFit, { flush: "post" });
  onMounted(() => {
    mounted = true;
    let width = -1;
    observer = new ResizeObserver(entries => {
      const next = entries[0].contentRect.width;
      // Observe the available width only: watching the font size would relayout repeatedly and
      // loop the observer.
      if (next !== width) {
        width = next;
        scheduleFit();
      }
    });
    if (nav.value) observer.observe(nav.value);
    document.fonts.ready.then(scheduleFit);
    document.fonts.addEventListener("loadingdone", scheduleFit);
    scheduleFit();
  });
  onBeforeUnmount(() => {
    mounted = false;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    document.fonts.removeEventListener("loadingdone", scheduleFit);
  });
  const emit = defineEmits<{ "update:modelValue": [value: string] }>();
</script>
<template>
  <aside ref="nav" class="nav">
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
