// The app copy is shared with the Tauri shell.
import { signal, Storage } from "nsh";
import { translator, type Locale } from "../../src/i18n/index.ts";

export type { Locale };

/** The language in use. Same default as the Tauri shell. */
export const locale = signal<Locale>("en");
export const { t, tx } = translator(() => locale());

const key = "locale";
const locales: string[] = ["en", "ja", "ko", "de", "fr", "ru", "zh-CN"];

export async function restoreLocale() {
  const saved = await Storage.getItem(key);
  if (saved && locales.includes(saved)) locale.set(saved as Locale);
}

export function setLocale(next: Locale) {
  locale.set(next);
  void Storage.setItem(key, next);
}
