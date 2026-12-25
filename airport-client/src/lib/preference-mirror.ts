import { watch } from "vue";
import type { Preferences } from "./preferences.ts";

/** Hands `save` the preferences now and after every change, one write at a time; returns the stop. */
export function mirrorPreferences(read: () => Preferences, save: (value: Preferences) => Promise<void>) {
  let written = Promise.resolve();
  return watch(
    read,
    value => {
      written = written.then(() => save(value)).catch(() => {});
    },
    { deep: true, immediate: true }
  );
}
