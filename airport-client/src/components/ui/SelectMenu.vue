<script setup lang="ts" generic="T extends string">
  import { computed, onBeforeUnmount, ref, useId, watch, type Component } from "vue";
  import { Check, ChevronDown } from "@lucide/vue";

  // A select drawn by the app instead of the system, so it matches the rest of the UI in both themes.
  const props = defineProps<{
    modelValue: T;
    options: { value: T; label: string; meta?: string }[];
    label: string;
    icon?: Component;
    disabled?: boolean;
  }>();
  const emit = defineEmits<{ "update:modelValue": [value: T] }>();
  const id = useId();
  const open = ref(false);
  const active = ref(0);
  const root = ref<HTMLElement | null>(null);
  const trigger = ref<HTMLButtonElement | null>(null);
  const list = ref<HTMLElement | null>(null);
  const current = computed(() => props.options.find(option => option.value === props.modelValue));

  // The list is fixed-positioned from the trigger's viewport rect, so an ancestor with
  // overflow (a dialog body, a scrolling card) cannot clip it; when the space below is
  // too small it opens upward instead. Requires no transformed ancestor, which would turn
  // itself into the containing block for fixed descendants — dialogs here have none.
  const listStyle = ref<Record<string, string>>({});
  function placeList() {
    const rect = trigger.value?.getBoundingClientRect();
    if (!rect) return;
    const gap = 6;
    const margin = 12;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const openUp = below < 160 && above > below;
    listStyle.value = {
      position: "fixed",
      left: "auto",
      right: `${Math.max(margin, window.innerWidth - rect.right)}px`,
      minWidth: `${rect.width}px`,
      maxHeight: `${Math.max(120, Math.min(240, openUp ? above : below))}px`,
      ...(openUp
        ? { top: "auto", bottom: `${window.innerHeight - rect.top + gap}px` }
        : { top: `${rect.bottom + gap}px`, bottom: "auto" }),
    };
  }
  // The fixed list does not follow the page: when anything else scrolls or the window
  // resizes, close it rather than leave it floating detached from its trigger.
  function onViewportChange(event?: Event) {
    if (event && list.value && event.target instanceof Node && list.value.contains(event.target)) return;
    close();
  }

  function show() {
    if (props.disabled) return;
    active.value = Math.max(
      0,
      props.options.findIndex(option => option.value === props.modelValue)
    );
    placeList();
    open.value = true;
  }
  function close(refocus = false) {
    open.value = false;
    if (refocus) trigger.value?.focus();
  }
  function choose(value: T) {
    if (props.disabled) return;
    if (value !== props.modelValue) emit("update:modelValue", value);
    close(true);
  }
  function onKeydown(event: KeyboardEvent) {
    if (props.disabled) return;
    const count = props.options.length;
    if (!open.value) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    const move: Record<string, number> = {
      ArrowDown: (active.value + 1) % count,
      ArrowUp: (active.value - 1 + count) % count,
      Home: 0,
      End: count - 1,
    };
    if (event.key in move) {
      event.preventDefault();
      active.value = move[event.key];
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(props.options[active.value].value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  }
  function onOutside(event: PointerEvent) {
    if (!root.value?.contains(event.target as Node)) close();
  }
  watch(open, value => {
    const op = value ? "addEventListener" : "removeEventListener";
    document[op]("pointerdown", onOutside as EventListener, true);
    window[op]("scroll", onViewportChange as EventListener, true);
    window[op]("resize", onViewportChange as EventListener);
  });
  watch(
    () => props.disabled,
    value => {
      if (value) close();
    }
  );
  onBeforeUnmount(() => {
    document.removeEventListener("pointerdown", onOutside as EventListener, true);
    window.removeEventListener("scroll", onViewportChange as EventListener, true);
    window.removeEventListener("resize", onViewportChange as EventListener);
  });
</script>
<template>
  <div ref="root" class="select-menu" :class="{ open }">
    <button
      ref="trigger"
      type="button"
      class="select-trigger"
      role="combobox"
      :disabled="disabled"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="id"
      :aria-label="label"
      :aria-activedescendant="open ? `${id}-${active}` : undefined"
      @click="open ? close() : show()"
      @keydown="onKeydown"
    >
      <component :is="icon" v-if="icon" class="select-icon" :size="16" />
      <span class="select-value">{{ current?.label }}</span>
      <ChevronDown class="select-chevron" :size="15" />
    </button>
    <ul v-if="open" :id="id" ref="list" class="select-list" role="listbox" :aria-label="label" :style="listStyle">
      <li
        v-for="(option, index) in options"
        :id="`${id}-${index}`"
        :key="option.value"
        role="option"
        :aria-selected="option.value === modelValue"
        :class="{ active: index === active, chosen: option.value === modelValue }"
        @pointerenter="active = index"
        @click="choose(option.value)"
      >
        <span class="select-label">{{ option.label }}</span><span v-if="option.meta" class="select-meta">{{
          option.meta
        }}</span
        ><Check v-if="option.value === modelValue" :size="15" :stroke-width="2.4" />
      </li>
    </ul>
  </div>
</template>
<style scoped>
  .select-menu {
    position: relative;
    flex: none;
    min-width: 150px;
  }
  .select-trigger {
    width: 100%;
    height: var(--control-height);
    min-height: var(--control-height);
    justify-content: flex-start;
    gap: var(--space-8);
    padding: 0 var(--space-10) 0 var(--space-12);
    border: 1px solid var(--border);
    border-radius: var(--radius-field);
    background: var(--bg);
    color: var(--strong);
    font-size: var(--font-body);
  }
  .select-trigger:hover:not(:disabled) {
    background: var(--bg);
    border-color: var(--selected-border);
    color: var(--strong);
  }
  .select-trigger:focus-visible,
  .select-menu.open .select-trigger {
    outline: none;
    border-color: var(--selected-border);
  }
  .select-icon {
    flex: none;
    color: var(--muted);
  }
  .select-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .select-chevron {
    flex: none;
    color: var(--muted);
    transition: transform 0.15s ease;
  }
  .open .select-chevron {
    transform: rotate(180deg);
  }
  .select-list {
    position: absolute;
    z-index: 30;
    top: calc(100% + 6px);
    right: 0;
    min-width: 100%;
    max-height: 240px;
    overflow-y: auto;
    margin: 0;
    padding: var(--space-5);
    list-style: none;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--bg);
    box-shadow: var(--shadow-popover);
  }
  .select-list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-14);
    min-height: 34px;
    padding: var(--space-6) var(--space-10);
    border-radius: var(--radius-field);
    color: var(--text);
    font-size: var(--font-body);
    white-space: nowrap;
    cursor: pointer;
  }
  .select-list li .select-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .select-list li .select-meta {
    flex: none;
    color: var(--muted);
    font-size: var(--font-body);
    font-variant-numeric: tabular-nums;
  }
  .select-list li.active {
    background: var(--hover);
  }
  .select-list li.chosen {
    color: var(--accent-text);
    font-weight: 600;
  }
  .select-list li svg {
    flex: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .select-chevron {
      transition: none;
    }
  }
</style>
