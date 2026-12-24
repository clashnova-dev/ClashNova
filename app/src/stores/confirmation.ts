// One confirmation at a time, as src/lib/confirmation.ts; that one is built on Vue's reactivity.
import { signal } from "nsh";
import type { MessageKey, Text } from "../../../src/i18n/index.ts";

export type Question = {
  title: Text;
  body: Text;
  confirmLabel: MessageKey;
  danger?: boolean;
  details?: Text[];
};

export const pending = signal<(Question & { settle(approved: boolean): void }) | null>(null);

/** As `confirm`, with a `cancel` that settles only this question — never one asked by somebody
 * else, as after a timeout. */
export function confirmOwned(question: Question): { result: Promise<boolean>; cancel: () => void } {
  if (pending()) return { result: Promise.resolve(false), cancel: () => {} };
  let settle = (_approved: boolean) => {};
  const result = new Promise<boolean>(resolve => {
    let settled = false;
    // A late second press cannot approve whatever is asked next.
    settle = approved => {
      if (settled) return;
      settled = true;
      pending.set(null);
      resolve(approved);
    };
    pending.set({ ...question, settle });
  });
  return { result, cancel: () => settle(false) };
}

export const confirm = (question: Question) => confirmOwned(question).result;
