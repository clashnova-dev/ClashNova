import type { MessageKey, MessageValues } from "../i18n";

// Choices for a subscription's auto-update period, shared by the add and edit dialogs.
// SelectMenu values are strings; "0" means off.
export function autoUpdateOptions(t: (key: MessageKey, values?: MessageValues) => string) {
  return [0, 1, 6, 12, 24, 48].map(hours => ({
    value: String(hours),
    label: hours ? t("subscriptions.everyHours", { hours }) : t("subscriptions.autoUpdateOff"),
  }));
}
