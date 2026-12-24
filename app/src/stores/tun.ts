// The privileged network service TUN mode needs (src/lib/tun-service.ts of the Tauri shell).
// Installing it asks for administrator rights through the system.
import { signal } from "nsh";
import type { TunStatus } from "../../../src/types/tun.ts";
import { t } from "../i18n.ts";
import { system } from "../native.ts";
import { announceNative, prepareNotifications } from "../services/notifications.ts";
import { notify } from "./notice.ts";

export const tunBusy = signal(false);
export const tunStatus = signal<TunStatus>({
  ready: false,
  running: false,
  outdated: false,
  message: "tun.tunServiceHasNotBeen",
});
let outdatedNoticeShown = false;

export async function refreshTunService() {
  const status = await system.tunStatus();
  tunStatus.set(status);
  return status;
}

export async function installTunService() {
  if (tunBusy()) throw "tun.busy";
  tunBusy.set(true);
  try {
    await prepareNotifications();
    tunStatus.set(await system.installTun());
    notify("tun.tunServiceInstalled");
    announceNative(t("tun.tunServiceInstalled"), "success");
  } catch (error) {
    await refreshTunService().catch(() => {});
    notify(String(error), "error");
    announceNative(t("tun.tunServiceInstallationDidNot"), "error");
    throw error;
  } finally {
    tunBusy.set(false);
  }
}

export async function uninstallTunService() {
  if (tunBusy()) return;
  tunBusy.set(true);
  try {
    tunStatus.set(await system.uninstallTun());
    notify("tun.tunServiceUninstalled");
    announceNative(t("tun.tunServiceUninstalled"), "success");
  } catch (error) {
    notify(String(error), "error");
    announceNative(t("tun.tunServiceRemovalDidNot"), "error");
  } finally {
    tunBusy.set(false);
  }
}

/** Installs the service if it is missing. One from an earlier version still works, so connecting
 * goes ahead and the user is told once per run that a repair would update it. */
export async function ensureTunService() {
  const status = await refreshTunService();
  if (!status.ready) return installTunService();
  if (status.outdated && !outdatedNoticeShown) {
    outdatedNoticeShown = true;
    notify("tun.serviceOutdatedNotice");
  }
}
