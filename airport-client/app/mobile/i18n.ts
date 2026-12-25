// The Flutter app's strings (scripts/export_i18n.dart), looked up the same way: a missing key
// falls back to English, then to the key itself, so a gap shows.
import { locale as deviceLocale, signal, Storage } from "nsh";
import de from "./i18n/de.json";
import en from "./i18n/en.json";
import fr from "./i18n/fr.json";
import ja from "./i18n/ja.json";
import ko from "./i18n/ko.json";
import ru from "./i18n/ru.json";
import zh from "./i18n/zh.json";

export type Language = "system" | "zh" | "en" | "ja" | "ko" | "de" | "fr" | "ru";
export const languages: Language[] = ["system", "zh", "en", "ja", "ko", "de", "fr", "ru"];

const tables: Record<string, Record<string, string>> = { de, en, fr, ja, ko, ru, zh };

export const language = signal<Language>("system");

function deviceCode(): string {
  const code = deviceLocale().toLowerCase();
  if (code.startsWith("zh")) return "zh";
  const primary = code.split(/[-_]/)[0]!;
  return primary in tables ? primary : "en";
}

/** The table in use (reactive). */
export function localeCode(): string {
  const chosen = language();
  return chosen === "system" ? deviceCode() : chosen;
}

export function t(key: string, params?: Record<string, string | number>): string {
  let value = tables[localeCode()]?.[key] ?? tables.en![key] ?? key;
  for (const [name, replacement] of Object.entries(params ?? {})) {
    value = value.replaceAll(`{${name}}`, String(replacement));
  }
  return value;
}

const storageKey = "language";

export async function restoreLanguage() {
  const saved = await Storage.getItem(storageKey);
  if (saved && languages.includes(saved as Language)) language.set(saved as Language);
}

export function setLanguage(next: Language) {
  language.set(next);
  void Storage.setItem(storageKey, next);
}
