<template>
  <Transition name="notice"
    ><div
      v-if="currentNotice"
      class="app-notice"
      :class="currentNotice.kind || 'info'"
      :role="currentNotice.kind === 'error' ? 'alert' : 'status'"
    >
      <component
        :is="currentNotice.kind === 'error' ? CircleAlert : currentNotice.kind === 'success' ? CircleCheck : Info"
        :size="19"
      />
      <div>
        <strong v-if="currentNotice.title">{{ currentNotice.title }}</strong>
        <p>{{ currentNotice.body }}</p>
      </div>
      <BaseButton @click="dismissNotice" :aria-label="t('notifications.dismissNotification')">
        <X :size="16" />
      </BaseButton></div
  ></Transition>
</template>
<script setup lang="ts">
  import { CircleAlert, CircleCheck, Info, X } from "@lucide/vue";
  import BaseButton from "./ui/BaseButton.vue";
  import { currentNotice, dismissNotice } from "../lib/notifications";
  import { translator, type Locale } from "../i18n";
  const props = defineProps<{ locale: Locale }>();
  const { t, tx } = translator(() => props.locale);
</script>
<style lang="scss" scoped>
  .app-notice {
    position: fixed;
    z-index: 90;
    right: 24px;
    bottom: 52px;
    max-width: min(440px, calc(100vw - 48px));
    display: flex;
    align-items: flex-start;
    gap: var(--space-10);
    padding: var(--space-14) var(--space-16);
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
    background: var(--bg);
    color: var(--strong);
    box-shadow: var(--shadow-popover);
    font-size: var(--font-body);
    line-height: 1.6;
  }
  .app-notice > svg {
    flex: none;
    margin-top: var(--space-2);
  }
  .app-notice > div {
    min-width: 0;
  }
  .app-notice p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .app-notice strong {
    display: block;
    margin-bottom: var(--space-2);
  }
  .app-notice.error > svg {
    color: var(--danger);
  }
  .app-notice.success > svg {
    color: var(--success);
  }
  .app-notice button {
    border: 0;
    background: transparent;
    min-height: 24px;
    min-width: 24px;
    padding: var(--space-2);
    color: var(--muted);
  }
  .notice-enter-active,
  .notice-leave-active {
    transition:
      opacity 0.15s,
      transform 0.15s;
  }
  .notice-enter-from,
  .notice-leave-to {
    opacity: 0;
    transform: translateY(8px);
  }
  @media (prefers-reduced-motion: reduce) {
    .notice-enter-active,
    .notice-leave-active {
      transition: none;
    }
  }
</style>
