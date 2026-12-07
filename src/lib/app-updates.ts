export type AppUpdateSettings = {
  automatic: boolean;
  intervalHours: number;
  viaProxy: boolean;
  endpoint: string;
  downloadBase: string;
};
export const defaultUpdateSettings: AppUpdateSettings = {
  automatic: true,
  intervalHours: 6,
  viaProxy: false,
  endpoint: "",
  downloadBase: "",
};
export function parseUpdateSettings(value: unknown): AppUpdateSettings | null {
  if (!value || typeof value !== "object") return null;
  const x = value as AppUpdateSettings;
  if (
    typeof x.automatic !== "boolean" ||
    typeof x.viaProxy !== "boolean" ||
    !Number.isFinite(x.intervalHours) ||
    x.intervalHours < 1 ||
    x.intervalHours > 168
  )
    return null;
  for (const key of ["endpoint", "downloadBase"] as const) {
    if (typeof x[key] !== "string") return null;
    if (!x[key]) continue;
    try {
      const url = new URL(x[key]);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.hash ||
        (key === "downloadBase" && url.search)
      )
        return null;
    } catch {
      return null;
    }
  }
  return { ...x };
}
export type UpdateResume = { connected: boolean; version: string; at: number };
export function validUpdateResume(value: unknown, now = Date.now()): value is UpdateResume {
  const x = value as UpdateResume | null;
  return (
    !!x &&
    typeof x.connected === "boolean" &&
    typeof x.version === "string" &&
    Number.isFinite(x.at) &&
    x.at <= now &&
    now - x.at < 86400000
  );
}
// The connection is left alone until the download and the signature check are both done. A failed
// install has to be rolled back, and a rollback that fails must not be reported as a success.
export async function installPreparedUpdate(actions: {
  download: () => Promise<void>;
  prepare: () => Promise<void>;
  install: () => Promise<void>;
  recover: () => Promise<void>;
}) {
  await actions.download();
  try {
    await actions.prepare();
    await actions.install();
  } catch (error) {
    try {
      await actions.recover();
    } catch (recovery) {
      throw new Error(`${String(error)}; ${String(recovery)}`);
    }
    throw error;
  }
}
