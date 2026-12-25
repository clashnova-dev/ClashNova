// components/settings/LanStorageSettings.vue: the folder that received files are saved to.
import { cleanup, signal, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import { core } from "../../native.ts";
import { notify } from "../../stores/notice.ts";
import { Button } from "../../ui/Button.tsx";
import { Card, SettingRow } from "./parts.tsx";
import { tip } from "../../ui/tip.tsx";

export function LanStorage() {
  const directory = signal("");
  const loading = signal(true);
  const choosing = signal(false);
  let alive = true;
  cleanup(() => (alive = false));

  const failed = (error: unknown) => {
    if (alive) notify(error instanceof Error ? error.message : String(error), "error");
  };

  core.lan
    .getSettings()
    .then(settings => alive && directory.set(settings.defaultSaveDir))
    .catch(failed)
    .finally(() => alive && loading.set(false));

  async function choose() {
    if (choosing() || loading()) return;
    choosing.set(true);
    try {
      const selected = await core.lan.pickSaveDirectory();
      if (alive && selected) {
        directory.set(selected);
        notify("settings.lanDirectorySaved", "success");
      }
    } catch (error) {
      failed(error);
    } finally {
      if (alive) choosing.set(false);
    }
  }

  return (
    <Card title={t("nav.lanTransfer")}>
      <SettingRow label={t("settings.lanSaveDirectory")} help={t("settings.lanSaveDirectoryHint")} first>
        <View class="min-w-0 max-w-[65%] shrink flex-row items-center justify-end gap-3">
          <View selectable class="min-w-0 shrink">
            <Text role="status" class="truncate text-body text-muted-foreground" tooltip={tip(directory())}>
              {loading() ? t("settings.lanDirectoryLoading") : directory() || t("settings.lanDefaultDirectory")}
            </Text>
          </View>
          <Button
            icon="folderOpen"
            iconClass="size-[15px]"
            label={t("settings.lanChooseDirectory")}
            disabled={loading() || choosing()}
            class="h-[34px] shrink-0"
            onPress={() => void choose()}
          />
        </View>
      </SettingRow>
    </Card>
  );
}
