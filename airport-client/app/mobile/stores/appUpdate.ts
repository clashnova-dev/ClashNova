// The Android app update of lib/core/app_update.dart: which release to offer, and fetching and
// installing its APK. The preferences use the keys the Flutter app keeps.
import { host, platform, signal, Storage } from "nsh";
import { releaseSums, updateOffer, type UpdateOffer } from "../core/index.ts";
import { appVersion } from "../env.ts";
import { AppError } from "../errors.ts";
import { downloadFile, httpsUrl } from "../services/http.ts";

const releaseApi = "https://api.github.com/repos/clashnova-dev/ClashNova-Mobile/releases/latest";

export const updateAutomatic = signal(true);
export const updateViaProxy = signal(false);
/** Set from elsewhere (a build or a synced setting); the page has no field for them. */
const endpoint = signal("");
const downloadBase = signal("");
export const availableUpdate = signal<UpdateOffer | null>(null);

export function setUpdateAutomatic(value: boolean) {
  updateAutomatic.set(value);
  void Storage.setItem("updateAutomatic", String(value));
}

export function setUpdateViaProxy(value: boolean) {
  updateViaProxy.set(value);
  void Storage.setItem("updateViaProxy", String(value));
}

async function fetchText(url: URL, limit: number): Promise<string> {
  const headers = url.hostname === "api.github.com" ? { accept: "application/vnd.github+json" } : undefined;
  return new TextDecoder().decode(await downloadFile(url, limit, headers));
}

/** `AppState.checkForUpdate`: the newer release, if there is one. */
export async function checkForUpdate(): Promise<UpdateOffer | null> {
  const abis = await host.call<string[]>("app.abis");
  let offer: UpdateOffer | null = null;
  if (abis.length > 0) {
    const url = httpsUrl(endpoint() || releaseApi);
    if (!url) throw new AppError("settings.rulesBadUrl");
    const release = await fetchText(url, 1024 * 1024);
    const sumsUrl = releaseSums(release, appVersion, downloadBase());
    if (sumsUrl) {
      const sums = await fetchText(new URL(sumsUrl), 64 * 1024);
      offer = updateOffer(release, sums, appVersion, abis, downloadBase());
    }
  }
  availableUpdate.set(offer);
  return offer;
}

/** Downloads the offered APK, around the VPN unless asked otherwise, and hands it to the system's
 * installer. `onProgress` gets the fraction, or null while the size is unknown. */
export async function installUpdate(offer: UpdateOffer, onProgress: (fraction: number | null) => void) {
  let bound = false;
  const stop = host.on("app.updateProgress", data => {
    const { received, total } = data as { received: number; total: number };
    onProgress(total > 0 ? received / total : null);
  });
  try {
    if (!updateViaProxy()) {
      bound = await host.call<boolean>("app.bindDirect", { enable: true });
      if (!bound) throw new AppError("settings.updateFailed", { error: "network" });
    }
    const path = await download(offer);
    if (!(await host.call<boolean>("app.canInstall"))) {
      await host.call("app.openInstallSettings");
      throw new AppError("settings.updatePermission");
    }
    await host.call("app.installApk", { path });
  } finally {
    stop();
    if (bound) await host.call("app.bindDirect", { enable: false });
  }
}

/** The host streams the APK to a file and checks its hash; it names what went wrong. */
async function download(offer: UpdateOffer): Promise<string> {
  try {
    // A large file on a slow line outlasts a host call's usual limit.
    return await host.call<string>("app.downloadUpdate", { ...offer }, { timeout: 0 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason.includes("apk_hash")) throw new AppError("settings.updateHashFailed");
    if (reason.includes("apk_size")) throw new AppError("settings.rulesTooLarge");
    if (reason.includes("apk_redirect")) throw new AppError("msg.redirectRejected");
    throw new AppError("settings.updateFailed", { error: reason });
  }
}

export async function restoreAppUpdate() {
  const [automatic, viaProxy, savedEndpoint, savedBase] = await Promise.all([
    Storage.getItem("updateAutomatic"),
    Storage.getItem("updateViaProxy"),
    Storage.getItem("updateEndpoint"),
    Storage.getItem("updateDownloadBase"),
  ]);
  if (automatic !== null) updateAutomatic.set(automatic === "true");
  if (viaProxy !== null) updateViaProxy.set(viaProxy === "true");
  endpoint.set(savedEndpoint ?? "");
  downloadBase.set(savedBase ?? "");
  // `AppState.init` looks once at start; a failure says nothing.
  if (platform.os === "android" && updateAutomatic()) void checkForUpdate().catch(() => {});
}
