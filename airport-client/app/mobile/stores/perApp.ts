// Android's per-app VPN list and the public Wi-Fi preset (`AppState.setPerApp`), kept under the
// keys the Flutter app uses.
import { host, platform, signal, Storage } from "nsh";
import { reconnect } from "./tunnel.ts";

export type PerAppMode = "bypass" | "include";

export const perAppMode = signal<PerAppMode>("bypass");
export const perAppPackages = signal<readonly string[]>([]);
export const publicWifi = signal(false);

export interface InstalledApp {
  package: string;
  label: string;
}

export function installedApps(system: boolean): Promise<InstalledApp[]> {
  return host.call<InstalledApp[]>("app.apps", { system });
}

/** The icon as a data URL, or null when the package has none. */
export function appIcon(packageName: string): Promise<string | null> {
  return host.call<string | null>("app.appIcon", { package: packageName });
}

export async function setPerApp(next: { mode: PerAppMode; packages: string[]; publicWifi: boolean }) {
  perAppMode.set(next.mode);
  perAppPackages.set(next.packages);
  publicWifi.set(next.publicWifi);
  await Promise.all([
    Storage.setItem("perAppMode", next.mode),
    Storage.setItem("perAppPackages", JSON.stringify(next.packages)),
    Storage.setItem("publicWifi", String(next.publicWifi)),
  ]);
  await reconnect();
}

/** What a connection config takes of it; the device is asked for the sign-in apps each time. */
export async function perAppSelection() {
  // Only Android has other apps to route.
  const android = platform.os === "android";
  return {
    mode: perAppMode(),
    packages: [...perAppPackages()],
    publicWifi: publicWifi(),
    defaultBrowser: android && publicWifi() ? await host.call<string | null>("app.defaultBrowser") : null,
    portalApps: android ? await host.call<string[]>("app.captivePortalApps") : [],
  };
}

export async function restorePerApp() {
  const [mode, packages, wifi] = await Promise.all([
    Storage.getItem("perAppMode"),
    Storage.getItem("perAppPackages"),
    Storage.getItem("publicWifi"),
  ]);
  if (mode === "include") perAppMode.set(mode);
  if (packages !== null) perAppPackages.set(parsePackages(packages));
  if (wifi !== null) publicWifi.set(wifi === "true");
}

function parsePackages(stored: string): string[] {
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  } catch {
    return [];
  }
}
