import { defineStore } from "pinia";
import { ref } from "vue";
import { msg, type Text } from "../i18n";
import { isNative } from "../lib/platform";
import { confirmation } from "../lib/confirmation";
import { useCoreStore } from "./core";
import { readClientSetting, writeClientSetting } from "../lib/settings-store";
import {
  defaultUpdateSettings,
  parseUpdateSettings,
  validUpdateResume,
  installPreparedUpdate,
  type AppUpdateSettings,
} from "../lib/app-updates";
import type { Update } from "@tauri-apps/plugin-updater";

export const useUpdateStore = defineStore("update", () => {
  const installedVersion = ref("0.1.0"),
    checkingUpdates = ref(false),
    installingUpdate = ref(false);
  const updateOffer = ref<{ version: string; notes: string } | null>(null),
    updateStatus = ref<Text>("");
  const settings = ref<AppUpdateSettings>({ ...defaultUpdateSettings }),
    loaded = ref(false);
  const downloaded = ref(0),
    total = ref(0),
    stage = ref<"idle" | "download" | "install">("idle");
  let pendingUpdate: Update | null = null,
    timer: ReturnType<typeof setTimeout> | undefined,
    stopped = true,
    generation = 0;
  const core = useCoreStore();
  async function clearPending() {
    const old = pendingUpdate;
    pendingUpdate = null;
    await old?.close();
  }
  async function load() {
    if (loaded.value) return;
    settings.value = await readClientSetting("appUpdateSettings", defaultUpdateSettings, parseUpdateSettings);
    loaded.value = true;
  }
  async function saveSettings(value: AppUpdateSettings) {
    if (checkingUpdates.value || installingUpdate.value) return;
    const parsed = parseUpdateSettings(value);
    if (!parsed) throw new Error("customRules.invalidUrl");
    await writeClientSetting("appUpdateSettings", parsed);
    settings.value = parsed;
    await clearPending();
    updateOffer.value = null;
    schedule();
  }
  async function checkUpdates(silent = false) {
    if (checkingUpdates.value || installingUpdate.value) return;
    checkingUpdates.value = true;
    const currentGeneration = generation;
    let incoming: Update | null = null;
    updateStatus.value = "";
    try {
      await load();
      if (currentGeneration !== generation) return;
      if (!isNative) {
        updateStatus.value = "settings.updateDesktopOnly";
        return;
      }
      // When the download is set to go through the proxy, a proxy that is momentarily unavailable
      // must not quietly send it direct.
      if (silent && settings.value.viaProxy && !core.connected) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const { Update } = await import("@tauri-apps/plugin-updater");
      const result = await invoke<ConstructorParameters<typeof Update>[0] | null>("check_app_update", {
        endpoint: settings.value.endpoint,
        downloadBase: settings.value.downloadBase,
        viaProxy: settings.value.viaProxy,
      });
      incoming = result ? new Update(result) : null;
      if (currentGeneration !== generation) return;
      await clearPending();
      if (currentGeneration !== generation) return;
      updateOffer.value = null;
      if (!result) {
        updateStatus.value = "settings.updateUpToDate";
        return;
      }
      pendingUpdate = incoming;
      incoming = null;
      updateOffer.value = { version: result.version, notes: result.body ?? "" };
    } catch (error) {
      if (currentGeneration !== generation) return;
      updateStatus.value = error instanceof Error ? error.message : String(error);
      if (!silent)
        core.showError((error instanceof Error ? error.message : String(error)) || "error.updateCheckFailed");
    } finally {
      // A native update handle that only comes back after the exit still has to be released, and
      // an update that is no longer valid must not be shown again.
      if (incoming) await incoming.close().catch(() => {});
      checkingUpdates.value = false;
    }
  }
  async function installUpdate() {
    if (!pendingUpdate || checkingUpdates.value || installingUpdate.value || core.busy) return;
    installingUpdate.value = true;
    try {
      if (
        !(await confirmation.request({
          title: "confirmation.updateTitle",
          body: msg("confirmation.updateBody", { version: pendingUpdate.version }),
          confirmLabel: "settings.installUpdate",
        }))
      )
        return;
      if (core.busy) throw new Error("native.connectionBusy");
      const update = pendingUpdate;
      downloaded.value = 0;
      total.value = 0;
      stage.value = "download";
      let prepared = false,
        wasConnected = false;
      const { useConnectionStore } = await import("./connection");
      const connection = useConnectionStore();
      await installPreparedUpdate({
        download: () =>
          update.download(
            event => {
              if (event.event === "Started") total.value = event.data.contentLength ?? 0;
              else if (event.event === "Progress") downloaded.value += event.data.chunkLength;
            },
            { timeout: 600000 }
          ),
        prepare: async () => {
          if (core.busy) throw new Error("native.connectionBusy");
          core.busy = true;
          prepared = true;
          wasConnected = core.connected;
          // The intent to restore is written to disk first: once the Windows installer starts it
          // exits this process outright.
          await writeClientSetting("appUpdateResume", {
            connected: wasConnected,
            version: update.version,
            at: Date.now(),
          });
          const client = await connection.bridge();
          connection.applySnapshot(await client.connection.disconnect());
          stage.value = "install";
          updateStatus.value = "settings.installingUpdate";
        },
        install: async () => {
          await update.install({ restartAfterInstall: true });
          const { relaunch } = await import("@tauri-apps/plugin-process");
          await relaunch();
        },
        recover: async () => {
          if (!prepared) return;
          try {
            const client = await connection.bridge();
            connection.applySnapshot(await client.connection.state());
            if (wasConnected && !core.connected) {
              await client.profile.save(connection.buildProfileConfig());
              connection.applySnapshot(await client.connection.connect(core.connectionMode));
            }
            await writeClientSetting("appUpdateResume", null);
          } finally {
            core.busy = false;
          }
        },
      });
    } catch (error) {
      updateStatus.value = error instanceof Error ? error.message : String(error);
      core.showError((error instanceof Error ? error.message : String(error)) || "error.updateInstallFailed");
    } finally {
      installingUpdate.value = false;
      stage.value = "idle";
    }
  }
  function schedule(initial = false) {
    clearTimeout(timer);
    if (stopped || !settings.value.automatic || !isNative) return;
    timer = setTimeout(
      async () => {
        await checkUpdates(true);
        schedule();
      },
      initial ? 15000 : settings.value.intervalHours * 3600000
    );
  }
  async function start() {
    stopped = false;
    try {
      await load();
      const resume = await readClientSetting<unknown>("appUpdateResume", null, value => value);
      if (resume != null) {
        // Consumed once, so a failure does not reconnect endlessly on every start. The node and
        // the mode come back from the existing persistence.
        await writeClientSetting("appUpdateResume", null);
        if (validUpdateResume(resume) && resume.connected && !core.connected) {
          const { useConnectionStore } = await import("./connection");
          await useConnectionStore().toggle();
        }
      }
      schedule(true);
    } catch (error) {
      core.showError(error instanceof Error ? error.message : String(error));
    }
  }
  function stop() {
    stopped = true;
    generation++;
    clearTimeout(timer);
    if (!installingUpdate.value) {
      updateOffer.value = null;
      void clearPending().catch(() => {});
    }
  }
  return {
    installedVersion,
    checkingUpdates,
    installingUpdate,
    updateOffer,
    updateStatus,
    checkUpdates,
    installUpdate,
    settings,
    loaded,
    downloaded,
    total,
    stage,
    load,
    saveSettings,
    start,
    stop,
  };
});
