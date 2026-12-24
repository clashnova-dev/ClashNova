// The name of a country or territory in one of the app's languages, or its code when unknown.
import { regionNames } from "./i18n/region-names.ts";

const tables = new Map<string, Map<string, string>>();

export function regionName(locale: string, code: string) {
  let table = tables.get(locale);
  if (!table) {
    const entries = (regionNames[locale] ?? regionNames.en!)
      .split("|")
      .map(entry => entry.split(":", 2) as [string, string]);
    table = new Map(entries);
    tables.set(locale, table);
  }
  return table.get(code.toUpperCase()) ?? code;
}
