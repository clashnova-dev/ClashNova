<script setup lang="ts" generic="T">
  import { computed, nextTick, ref } from "vue";
  import { useVirtualWindow } from "../../composables/useVirtualWindow";
  const props = withDefaults(
    defineProps<{
      items: readonly T[];
      itemKey: (item: T) => string;
      itemHeight?: number;
      columns?: number;
      gap?: number;
      label: string;
    }>(),
    { itemHeight: 56, columns: 1, gap: 0 }
  );
  const viewport = ref<HTMLElement>();
  const rows = computed(() => Math.ceil(props.items.length / props.columns));
  const { range } = useVirtualWindow(viewport, rows, () => props.itemHeight + props.gap);
  const visible = computed(() => props.items.slice(range.value.start * props.columns, range.value.end * props.columns));
  async function navigate(event: KeyboardEvent) {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-virtual-index]");
    if (!cell || !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const index = Number(cell.dataset.virtualIndex);
    const delta =
      event.key === "ArrowDown"
        ? props.columns
        : event.key === "ArrowUp"
          ? -props.columns
          : event.key === "ArrowLeft"
            ? -1
            : 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? props.items.length - 1
          : Math.max(0, Math.min(props.items.length - 1, index + delta));
    event.preventDefault();
    const rowTop = Math.floor(next / props.columns) * (props.itemHeight + props.gap);
    const element = viewport.value!;
    if (rowTop < element.scrollTop) element.scrollTop = rowTop;
    else if (rowTop + props.itemHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = rowTop + props.itemHeight - element.clientHeight;
    // Let the scroll window commit first, then look for the keyboard target that has not rendered
    // yet.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await nextTick();
    const target = element.querySelector<HTMLElement>(`[data-virtual-index="${next}"]`);
    (target?.querySelector<HTMLElement>("button:not(:disabled)") ?? target)?.focus();
  }
  // A changed search/sort shows a new list: callers reset the window to the top with this,
  // or the viewport stays scrolled into what is now a much shorter/reordered list.
  function scrollToTop() {
    if (viewport.value) viewport.value.scrollTop = 0;
  }
  defineExpose({ scrollToTop });
</script>
<template>
  <div ref="viewport" class="virtual-list" role="group" :aria-label="label" tabindex="0" @keydown="navigate">
    <div :style="{ height: `${range.before}px` }" aria-hidden="true" />
    <div
      class="virtual-list__grid"
      :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${gap}px` }"
    >
      <div
        v-for="(item, i) in visible"
        :key="itemKey(item)"
        class="virtual-list__item"
        tabindex="-1"
        :data-virtual-index="range.start * columns + i"
        :style="{ height: `${itemHeight}px` }"
      >
        <slot :item="item" :index="range.start * columns + i" />
      </div>
    </div>
    <div :style="{ height: `${range.after}px` }" aria-hidden="true" />
  </div>
</template>
<style scoped lang="scss">
  .virtual-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
  }
  .virtual-list__grid {
    display: grid;
  }
  .virtual-list__item {
    min-width: 0;
  }
  .virtual-list__item :deep(> button) {
    width: 100%;
    height: 100%;
  }
</style>
