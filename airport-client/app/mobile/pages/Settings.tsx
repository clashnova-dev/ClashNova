// lib/pages/settings_page.dart. The account rows only show in a signed-in build, which is off.
import { platform, signal } from "nsh";
import { OptionSheet, PickerOption } from "../components/OptionSheet.tsx";
import { Page } from "../components/Page.tsx";
import { GroupLabel, RowDivider, SettingsList, SettingsRow } from "../components/settings.tsx";
import { Gap } from "../components/ui.tsx";
import { appVersion } from "../env.ts";
import { language, languages, setLanguage, t, type Language } from "../i18n.ts";
import { open } from "../nav.ts";
import { availableUpdate } from "../stores/appUpdate.ts";
import { perAppPackages, publicWifi } from "../stores/perApp.ts";
import {
  routeModes,
  setTheme,
  theme,
  type RouteMode,
  type ThemeChoice,
} from "../stores/app.ts";
import { currentMode, setRouteMode } from "../stores/tunnel.ts";
import { activeNodes, chain, chainSummary, currentNode, externalSubs } from "../stores/subscriptions.ts";
import { tunStack } from "../stores/settings.ts";

const themes: ThemeChoice[] = ["system", "light", "dark"];
const languageNames: Partial<Record<Language, string>> = {
  ja: "日本語",
  ko: "한국어",
  de: "Deutsch",
  fr: "Français",
  ru: "Русский",
};

const perAppSummary = () =>
  perAppPackages().length === 0 && !publicWifi()
    ? t("settings.allApps")
    : t("settings.perAppCount", { n: perAppPackages().length });
const updateSummary = () => {
  const offer = availableUpdate();
  return offer ? t("settings.updateAvailable", { version: offer.version }) : `v${appVersion}`;
};
const modeLabel = (value: RouteMode) => t(`mode.${value.toLowerCase()}`);
const themeLabel = (value: ThemeChoice) => t(`theme.${value}`);
const languageLabel = (value: Language) => languageNames[value] ?? t(`lang.${value}`);

export function SettingsPage() {
  const sheet = signal<"mode" | "theme" | "language" | null>(null);
  const close = () => sheet.set(null);
  const node = () => (activeNodes().length === 0 ? t("common.none") : currentNode()?.name || t("home.autoSelect"));

  return (
    <Page title={t("settings.title")} back>
      <SettingsList>
        <GroupLabel text={t("settings.proxy")} />
        <SettingsRow
          icon="route"
          title={t("settings.routeMode")}
          value={modeLabel(currentMode() as RouteMode)}
          onPress={() => sheet.set("mode")}
        />
        <RowDivider />
        <SettingsRow icon="layers" title={t("settings.node")} value={node()} onPress={() => open("nodes")} />
        <RowDivider />
        <SettingsRow
          icon="link"
          title={t("chain.title")}
          value={chain().length >= 2 ? chainSummary() : t("chain.off")}
          onPress={() => open("chain")}
        />
        <RowDivider />
        <SettingsRow
          icon="rss"
          title={t("settings.subscription")}
          value={t("settings.subCount", { n: externalSubs().length })}
          onPress={() => open("subscriptions")}
        />
        <If when={platform.os === "android"}>
          <RowDivider />
          <SettingsRow icon="appWindow" title={t("settings.perApp")} value={perAppSummary()} onPress={() => open("perApp")} />
        </If>
        <RowDivider />
        <SettingsRow icon="waypoints" title={t("settings.network")} value={tunStack()} onPress={() => open("network")} />
        <Gap height={18} />
        <GroupLabel text={t("settings.general")} />
        <SettingsRow
          icon="sunMoon"
          title={t("settings.theme")}
          value={themeLabel(theme())}
          onPress={() => sheet.set("theme")}
        />
        <RowDivider />
        <SettingsRow
          icon="languages"
          title={t("settings.language")}
          value={languageLabel(language())}
          onPress={() => sheet.set("language")}
        />
        <If when={platform.os === "android"}>
          <RowDivider />
          <SettingsRow icon="download" title={t("settings.update")} value={updateSummary()} onPress={() => open("update")} />
        </If>
        <RowDivider />
        <SettingsRow icon="info" title={t("settings.about")} value={`v${appVersion}`} onPress={() => open("about")} />
      </SettingsList>

      <OptionSheet open={sheet() === "mode"} title={t("settings.routeMode")} onClose={close}>
        <Each of={routeModes}>
          {value => (
            <PickerOption
              label={modeLabel(value())}
              desc={t(`mode.${value().toLowerCase()}Desc`)}
              selected={currentMode() === value()}
              onPress={() => {
                setRouteMode(value());
                close();
              }}
            />
          )}
        </Each>
      </OptionSheet>
      <OptionSheet open={sheet() === "theme"} title={t("theme.title")} onClose={close}>
        <Each of={themes}>
          {value => (
            <PickerOption
              label={themeLabel(value())}
              selected={theme() === value()}
              onPress={() => {
                setTheme(value());
                close();
              }}
            />
          )}
        </Each>
      </OptionSheet>
      <OptionSheet open={sheet() === "language"} title={t("lang.title")} onClose={close}>
        <Each of={languages}>
          {value => (
            <PickerOption
              label={languageLabel(value())}
              selected={language() === value()}
              onPress={() => {
                setLanguage(value());
                close();
              }}
            />
          )}
        </Each>
      </OptionSheet>
    </Page>
  );
}
