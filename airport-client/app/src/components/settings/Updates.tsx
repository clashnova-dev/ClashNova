// The "App updates" group (components/settings/AppUpdateSettings.vue).
import { linkedSignal, signal, Text, View } from "nsh";
import type { AppUpdateSettings } from "../../../../src/lib/app-updates.ts";
import type { Text as Message } from "../../../../src/i18n/index.ts";
import { t, tx } from "../../i18n.ts";
import {
  checkUpdates,
  checkingUpdates,
  installUpdate,
  installingUpdate,
  loadUpdateSettings,
  saveUpdateSettings,
  updateDownload,
  updateOffer,
  updateReady,
  updateSettings,
  updateStatus,
} from "../../stores/update.ts";
import { Button } from "../../ui/Button.tsx";
import { ProgressBar } from "../../ui/ProgressBar.tsx";
import { ToggleSwitch } from "../../ui/ToggleSwitch.tsx";
import { Failure, NumberInput, SettingRow } from "./parts.tsx";

const mebibytes = (bytes: number) => (bytes / 1048576).toFixed(1);

function downloadText() {
  const progress = updateDownload();
  if (!progress) return "";
  const of = progress.total ? ` / ${mebibytes(progress.total)} MiB` : "";
  return `${t("updates.downloading")} · ${mebibytes(progress.received)} MiB${of}`;
}

const percent = () => {
  const progress = updateDownload();
  return progress?.total ? (progress.received / progress.total) * 100 : 0;
};

export function Updates() {
  const interval = linkedSignal(() => String(updateSettings().intervalHours));
  const saving = signal(false);
  const error = signal<Message>("");
  const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
  void loadUpdateSettings().catch(cause => error.set(reason(cause)));
  const locked = () => !updateReady() || checkingUpdates() || installingUpdate() || saving();

  async function save(patch: Partial<AppUpdateSettings>) {
    saving.set(true);
    error.set("");
    try {
      await saveUpdateSettings({ ...updateSettings(), ...patch });
      updateStatus.set("updates.saved");
    } catch (cause) {
      error.set(reason(cause));
      interval.set(String(updateSettings().intervalHours));
    } finally {
      saving.set(false);
    }
  }

  function commitInterval() {
    const value = Number(interval().trim());
    const saved = updateSettings().intervalHours;
    if (!Number.isInteger(value) || value < 1 || value > 168) return interval.set(String(saved));
    if (value !== saved && !locked()) void save({ intervalHours: value });
  }

  return (
    <View role="group" accessibilityLabel={t("settings.appUpdates")} class="min-w-0">
      <View class="mb-3 flex-row items-center justify-between gap-3">
        <Text class="text-title font-[650] leading-[22px] text-foreground" role="header">
          {t("settings.appUpdates")}
        </Text>
        <Button label={t("settings.checkForUpdates")} disabled={locked()} onPress={() => void checkUpdates()} />
      </View>
      <SettingRow label={t("updates.automatic")} first>
        <ToggleSwitch
          checked={updateSettings().automatic}
          label={t("updates.automatic")}
          disabled={locked()}
          onChange={automatic => void save({ automatic })}
        />
      </SettingRow>
      <SettingRow label={t("updates.interval")}>
        <NumberInput
          narrow
          label={t("updates.interval")}
          value={interval()}
          disabled={locked()}
          onChange={interval.set}
          onCommit={commitInterval}
        />
      </SettingRow>
      <SettingRow label={t("updates.proxy")}>
        <ToggleSwitch
          checked={updateSettings().viaProxy}
          label={t("updates.proxy")}
          disabled={locked()}
          onChange={viaProxy => void save({ viaProxy })}
        />
      </SettingRow>
      <If when={error()}>
        <Failure text={tx(error())} />
      </If>
      <If when={updateStatus()}>
        <Text role="status" class="mb-3 text-body leading-[1.6] text-muted-foreground">
          {tx(updateStatus())}
        </Text>
      </If>
      <If when={updateOffer()}>
        <View class="flex-row items-center justify-between gap-3 border-t border-line py-3">
          <View class="min-w-0 shrink">
            <Text class="text-body text-muted-foreground">
              {t("settings.updateAvailable", { version: updateOffer()?.version ?? "" })}
            </Text>
            <Text class="mt-1 max-w-[420px] text-body text-muted-foreground">{updateOffer()?.notes ?? ""}</Text>
          </View>
          <Button
            variant="primary"
            label={t("settings.installUpdate")}
            disabled={installingUpdate() || checkingUpdates()}
            onPress={() => void installUpdate()}
          />
        </View>
      </If>
      <If when={updateDownload()}>
        <View role="status" class="mt-3 gap-2">
          <Text class="text-body text-muted-foreground">{downloadText()}</Text>
          <ProgressBar value={percent()} label={t("updates.downloading")} />
        </View>
      </If>
    </View>
  );
}
