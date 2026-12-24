// The per-application network policies (appPolicies of src/stores/settings.ts). The native side
// owns the file; setting one is in connection.ts, which the running core has to follow.
import { signal } from "nsh";
import { parseAppPolicies, type AppPolicy } from "../../../src/lib/app-policies.ts";
import { settings } from "../native.ts";

export const appPolicies = signal<Record<string, AppPolicy>>({});

export async function loadAppPolicies() {
  appPolicies.set(parseAppPolicies(await settings.get("appPolicies")));
}
