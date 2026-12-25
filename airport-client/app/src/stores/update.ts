// Looking for a newer version and putting it in place (src/stores/update.ts of the Tauri shell).
// The checks and the rollback rule are the ones both shells use.
import { signal, untracked } from "nsh";
import { msg, type Text } from "../../../src/i18n/index.ts";
import {
  defaultUpdateSettings,
  installPreparedUpdate,
  parseUpdateSettings,
  validUpdateResume,
  type AppUpdateSettings,
} from "../../../src/lib/app-updates.ts";
import { core, settings, updates } from "../native.ts";
import { restart } from "../services/window.ts";
import { confirm } from "./confirmation.ts";
import { applySnapshot, profileConfig, toggle } from "./connection.ts";
import { busy, connected, connectionMode } from "./core.ts";
import { notify } from "./notice.ts";

export const updateSettings = signal<AppUpdateSettings>({ ...defaultUpdateSettings });
export const updateReady = signal(false);
export const checkingUpdates = signal(false);
export const installingUpdate = signal(false);
export const updateOffer = signal<{ version: string; notes: string } | null>(null);
export const updateStatus = signal<Text>("");
/** Set while an update is downloading. */
export const updateDownload = signal<{ received: number; total?: number | null } | null>(null);

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

let loading: Promise<void> | undefined;
export function loadUpdateSettings() {
  loading ??= settings.get("appUpdateSettings").then(
    stored => {
      updateSettings.set(parseUpdateSettings(stored) ?? { ...defaultUpdateSettings });
      updateReady.set(true);
    },
    error => {
      // Left to be read again, so a later save cannot overwrite the file with the defaults.
      loading = undefined;
      throw error;
    }
  );
  return loading;
}

export async function saveUpdateSettings(value: AppUpdateSettings) {
  if (untracked(checkingUpdates) || untracked(installingUpdate)) return;
  const parsed = parseUpdateSettings(value);
  if (!parsed) throw new Error("customRules.invalidUrl");
  await settings.set("appUpdateSettings", parsed);
  updateSettings.set(parsed);
  updateOffer.set(null);
  schedule();
}

export async function checkUpdates(silent = false) {
  if (untracked(checkingUpdates) || untracked(installingUpdate)) return;
  checkingUpdates.set(true);
  updateStatus.set("");
  try {
    await loadUpdateSettings();
    const { endpoint, downloadBase, viaProxy } = untracked(updateSettings);
    // When the download is set to go through the proxy, a proxy that is momentarily unavailable
    // must not quietly send it direct.
    if (silent && viaProxy && !untracked(connected)) return;
    const offer = await updates.check(endpoint, downloadBase, viaProxy);
    updateOffer.set(offer);
    if (!offer) updateStatus.set("settings.updateUpToDate");
  } catch (error) {
    updateStatus.set(reason(error));
    if (!silent) notify(reason(error) || "error.updateCheckFailed", "error");
  } finally {
    checkingUpdates.set(false);
  }
}

export async function installUpdate() {
  const offer = untracked(updateOffer);
  if (!offer || untracked(checkingUpdates) || untracked(installingUpdate) || untracked(busy)) return;
  installingUpdate.set(true);
  try {
    const approved = await confirm({
      title: "confirmation.updateTitle",
      body: msg("confirmation.updateBody", { version: offer.version }),
      confirmLabel: "settings.installUpdate",
    });
    if (!approved) return;
    if (untracked(busy)) throw new Error("native.connectionBusy");
    let prepared = false;
    let wasConnected = false;
    updateStatus.set("");
    updateDownload.set({ received: 0 });
    await installPreparedUpdate({
      download: () => updates.download(progress => updateDownload.set(progress)),
      prepare: async () => {
        if (untracked(busy)) throw new Error("native.connectionBusy");
        busy.set(true);
        prepared = true;
        wasConnected = untracked(connected);
        // The intent to restore is on disk first: the installed version reads it when it starts.
        await settings.set("appUpdateResume", { connected: wasConnected, version: offer.version, at: Date.now() });
        applySnapshot(await core.connection.disconnect());
        updateDownload.set(null);
        updateStatus.set("settings.installingUpdate");
      },
      install: async () => {
        await updates.install();
        await restart();
      },
      recover: async () => {
        if (!prepared) return;
        try {
          applySnapshot(await core.connection.state());
          if (wasConnected && !untracked(connected)) {
            await core.profile.save(profileConfig());
            applySnapshot(await core.connection.connect(untracked(connectionMode)));
          }
          await settings.set("appUpdateResume", null);
        } finally {
          busy.set(false);
        }
      },
    });
  } catch (error) {
    updateStatus.set(reason(error));
    notify(reason(error) || "error.updateInstallFailed", "error");
  } finally {
    updateDownload.set(null);
    installingUpdate.set(false);
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(initial = false) {
  clearTimeout(timer);
  const { automatic, intervalHours } = untracked(updateSettings);
  if (!automatic) return;
  timer = setTimeout(
    async () => {
      await checkUpdates(true);
      schedule();
    },
    initial ? 15_000 : intervalHours * 3_600_000
  );
}

/** Reconnects after an update that interrupted a connection, then looks for the next one. */
export async function startUpdates() {
  await loadUpdateSettings();
  const resume = await settings.get("appUpdateResume");
  if (resume != null) {
    // Consumed once, so a failure does not reconnect endlessly on every start.
    await settings.set("appUpdateResume", null);
    if (validUpdateResume(resume) && resume.connected && !untracked(connected)) await toggle();
  }
  schedule(true);
}
