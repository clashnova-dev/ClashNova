<script setup lang="ts">
  // Unified button. Renders a native <button>; all styling lives in this file (scoped),
  // self-contained per variant. Defaults the type to "button" (a raw <button> defaults to
  // "submit" and can accidentally submit the surrounding form).
  defineOptions({ inheritAttrs: false });

  withDefaults(
    defineProps<{
      variant?: "default" | "primary" | "danger" | "ghost" | "link" | "icon";
      type?: "button" | "submit" | "reset";
      block?: boolean;
    }>(),
    { variant: "default", type: "button", block: false }
  );
</script>

<template>
  <button :type="type" :class="['base-button', `bb-${variant}`, { 'bb-block': block }]" v-bind="$attrs">
    <slot />
  </button>
</template>

<style scoped>
  .bb-block {
    width: 100%;
  }

  /* primary — the main call to action. */
  .bb-primary {
    border-color: var(--accent-text);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .bb-primary:hover:not(:disabled) {
    background: var(--primary-hover);
    border-color: var(--accent-text);
    color: var(--on-accent);
  }

  /* danger — destructive actions (remove / delete). */
  .bb-danger {
    border-color: var(--danger-border);
    color: var(--danger);
  }
  .bb-danger:hover:not(:disabled) {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: var(--danger);
  }

  /* ghost — borderless, for subtle inline actions. */
  .bb-ghost {
    background: transparent;
    border-color: transparent;
  }
  .bb-ghost:hover:not(:disabled) {
    background: var(--hover);
    border-color: transparent;
    color: var(--accent-text);
  }

  /* link — looks like inline text, no chrome. */
  .bb-link {
    gap: var(--space-5);
    min-height: 28px;
    padding: var(--space-4) 0;
    border: 0;
    background: none;
    color: var(--accent-text);
    font-size: var(--font-body);
    white-space: nowrap;
  }
  .bb-link:hover:not(:disabled) {
    background: none;
    border: 0;
    text-decoration: underline;
  }

  /* icon — square icon-only button. */
  .bb-icon {
    flex: none;
    width: var(--control-height);
    min-height: var(--control-height);
    padding: var(--space-6);
  }
</style>
