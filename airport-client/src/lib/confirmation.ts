import { shallowRef, readonly } from "vue";
import type { MessageKey, Text } from "../i18n/index.ts";

export type Confirmation = {
  title: Text;
  body: Text;
  confirmLabel?: MessageKey;
  danger?: boolean;
  details?: Text[];
};

// A single modal, no queued approvals. A stale close/double-click cannot approve another action.
export function createConfirmation() {
  const current = shallowRef<(Confirmation & { id: number }) | null>(null);
  let sequence = 0;
  let resolve: ((approved: boolean) => void) | undefined;
  function settle(id: number, approved: boolean) {
    if (current.value?.id !== id) return;
    const finish = resolve;
    resolve = undefined;
    current.value = null;
    finish?.(approved === true);
  }
  function open(options: Confirmation): number | null {
    if (current.value) return null;
    return (current.value = { ...options, id: ++sequence }).id;
  }
  return {
    current: readonly(current),
    request(options: Confirmation): Promise<boolean> {
      if (current.value) return Promise.resolve(false);
      return new Promise<boolean>(finish => {
        open(options);
        resolve = finish;
      });
    },
    // Like `request`, but the returned cancel settles ONLY this dialog: a caller that timed
    // out (or never got the dialog because another was open) cannot dismiss an unrelated
    // confirmation the user is looking at.
    requestOwned(options: Confirmation): { result: Promise<boolean>; cancel: () => void } {
      let id: number | null = null;
      const result = new Promise<boolean>(finish => {
        id = open(options);
        if (id === null) {
          finish(false);
          return;
        }
        resolve = finish;
      });
      return {
        result,
        cancel: () => {
          if (id !== null) settle(id, false);
        },
      };
    },
    settle,
    cancel() {
      if (current.value) settle(current.value.id, false);
    },
  };
}
export const confirmation = createConfirmation();
