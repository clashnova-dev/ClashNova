import { subscriptionsStoreKey, type SettingStore, type StoreStatus } from "./settings-store.ts";
import type { SubscriptionApi } from "../bridge";

async function clearLegacyCopy(store: SettingStore | null, status?: StoreStatus) {
  if (!store || status?.useStore === false) return;
  try {
    if ((await store.get(subscriptionsStoreKey)) == null) return;
    await store.set(subscriptionsStoreKey, null);
    await store.save();
  } catch {
    /* A cleanup failure cannot invalidate the authoritative, durable file. */
  }
}

/** The dedicated file wins, including an intentionally empty list. The old setting is migration-only. */
export async function loadExternalSubscriptions(
  api: SubscriptionApi,
  legacy: SettingStore | null,
  status?: StoreStatus
): Promise<unknown[]> {
  const current: unknown = JSON.parse(await api.load());
  if (Array.isArray(current)) {
    await clearLegacyCopy(legacy, status);
    return current;
  }
  if (current !== null) throw new Error("native.subscriptionListInvalid");
  // `null` means the file is absent; a failed read must never look like an empty file.
  if (!legacy || status?.useStore === false) throw new Error("error.preferencesNotSaved");
  const previous = await legacy.get(subscriptionsStoreKey);
  if (previous == null) return [];
  if (!Array.isArray(previous)) throw new Error("native.subscriptionListInvalid");
  await api.save(JSON.stringify(previous));
  const checked: unknown = JSON.parse(await api.load());
  if (JSON.stringify(checked) !== JSON.stringify(previous)) throw new Error("error.preferencesNotSaved");
  await clearLegacyCopy(legacy, status);
  return previous;
}

export const activeSubscriptionStoreKey = "activeSubscriptionId";

/** The native selection wins. An empty string means it was turned off deliberately, and must not
 * be read as missing and fall back to the first entry. */
export async function loadActiveSubscription(
  store: SettingStore,
  webviewCopy: string | null,
  legacyId: string
): Promise<string | null> {
  const current = await store.get(activeSubscriptionStoreKey);
  if (current != null) {
    if (typeof current !== "string") throw new Error("error.preferencesNotSaved");
    return current;
  }
  if (webviewCopy) {
    try {
      const value = JSON.parse(webviewCopy);
      if (typeof value?.activeExternalId === "string") return value.activeExternalId;
    } catch {
      /* A corrupt old cache must not overwrite settings from an older version that still work. */
    }
  }
  return legacyId || null;
}

export async function saveActiveSubscription(store: SettingStore, id: string): Promise<void> {
  await store.set(activeSubscriptionStoreKey, id);
  await store.save();
}
