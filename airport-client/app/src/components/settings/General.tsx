// Appearance, language, startup and where the logs are (the "General" group).
import { Text, View } from "nsh";
import { locale, setLocale, t, tx, type Locale } from "../../i18n.ts";
import { setShowTraySpeed, setTheme, showTraySpeed, theme, type Theme } from "../../stores/preferences.ts";
import {
  autostartBusy,
  autostartEnabled,
  autostartError,
  autostartReady,
  logPath,
  openLogs,
  toggleAutostart,
} from "../../stores/settings.ts";
import { Button } from "../../ui/Button.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { SelectMenu } from "../../ui/SelectMenu.tsx";
import { ToggleSwitch } from "../../ui/ToggleSwitch.tsx";
import { Card, Failure, SettingRow } from "./parts.tsx";
import { LanStorage } from "./LanStorage.tsx";
import { tip } from "../../ui/tip.tsx";

const languages = () => [
  { value: "en", label: "English" },
  { value: "ja", label: t("settings.languageJapanese") },
  { value: "ko", label: "한국어" },
  { value: "de", label: "Deutsch" },
  { value: "fr", label: "Français" },
  { value: "ru", label: "Русский" },
  { value: "zh-CN", label: t("settings.languageChinese") },
];

export function General() {
  return (
    <View class="gap-6">
      <Card title={t("settings.appearanceLanguage")}>
        <SettingRow label={t("settings.language")} first>
          <SelectMenu
            value={locale()}
            options={languages()}
            label={t("settings.interfaceLanguage")}
            class="w-[200px] min-w-[200px]"
            onChange={value => setLocale(value as Locale)}
          />
        </SettingRow>
        <SettingRow label={t("settings.theme")}>
          <SegmentedControl
            setting
            value={theme()}
            label={t("settings.theme")}
            options={[
              { value: "system", label: t("settings.themeSystem"), icon: "monitor" },
              { value: "light", label: t("settings.themeLight"), icon: "sun" },
              { value: "dark", label: t("settings.themeDark"), icon: "moon" },
            ]}
            onChange={value => setTheme(value as Theme)}
          />
        </SettingRow>
        <SettingRow label={t("settings.showLiveSpeed")} help={t("settings.showUploadAndDownloadSpeed")}>
          <ToggleSwitch
            compact
            checked={showTraySpeed()}
            label={t("settings.showLiveSpeed")}
            onChange={setShowTraySpeed}
          />
        </SettingRow>
      </Card>
      <Card title={t("settings.startup")}>
        <SettingRow label={t("settings.launchAtLogin")} help={t("settings.startAirportWhenYouLog")} first>
          <ToggleSwitch
            compact
            checked={autostartEnabled()}
            label={t("settings.launchAtLogin")}
            disabled={autostartBusy() || !autostartReady()}
            onChange={() => void toggleAutostart()}
          />
        </SettingRow>
        <If when={autostartError()}>
          <Failure text={tx(autostartError())} />
        </If>
      </Card>
      <LanStorage />
      <If when={logPath()}>
        <Card title={t("settings.logs")}>
          <SettingRow label={t("settings.logDirectory")} help={t("settings.logDirectoryHelp")} first>
            <View class="min-w-0 flex-1 flex-row items-center justify-end gap-3">
              <Text
                class="min-w-0 shrink truncate font-mono text-[10.66px] text-muted-foreground"
                tooltip={tip(logPath())}
              >
                {logPath()}
              </Text>
              <Button label={t("settings.openLogFolder")} onPress={openLogs} />
            </View>
          </SettingRow>
        </Card>
      </If>
    </View>
  );
}
