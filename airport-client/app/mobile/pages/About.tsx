// AboutPage in lib/pages/settings_page.dart.
import { Image, openUrl, View } from "nsh";
import { Label } from "../components/Label.tsx";
import { Page } from "../components/Page.tsx";
import { RowDivider, SettingsList, SettingsRow } from "../components/settings.tsx";
import { Gap } from "../components/ui.tsx";
import { appVersion, githubUrl, telegramUrl, xUrl } from "../env.ts";
import { t } from "../i18n.ts";
import { open } from "../nav.ts";
import appIcon from "../assets/app-icon.png";

function visit(url: string) {
  // As in the Flutter app, a link nothing can open does nothing.
  openUrl(url).catch(() => {});
}

export function AboutPage() {
  return (
    <Page title={t("settings.about")} back>
      <SettingsList>
        <View class="flex-row items-center" style={{ paddingHorizontal: 2, paddingTop: 8, paddingBottom: 18 }}>
          <Image src={appIcon} style={{ width: 56, height: 56, borderRadius: 12 }} />
          <Gap width={14} />
          <View>
            <Label class="text-foreground" text="ClashNova" size={18} weight="700" />
            <Gap height={3} />
            <Label class="text-muted-foreground" text={`v${appVersion}`} size={13} />
          </View>
        </View>
        <SettingsRow icon="brandGithub" iconTint="tint-primary" title="GitHub" onPress={() => visit(githubUrl)} />
        <RowDivider />
        <SettingsRow icon="brandX" iconTint="tint-primary" title="X" onPress={() => visit(xUrl)} />
        <RowDivider />
        <SettingsRow icon="brandTelegram" iconTint="tint-primary" title="Telegram" onPress={() => visit(telegramUrl)} />
        <RowDivider />
        <SettingsRow icon="circleHelp" title={t("settings.help")} onPress={() => open("help")} />
        <RowDivider />
        <SettingsRow icon="info" title={t("settings.version")} value={`v${appVersion}`} />
        <RowDivider />
        <SettingsRow icon="cpu" title={t("settings.kernel")} value="sing-box · libbox" />
        <RowDivider />
        <SettingsRow icon="fileText" title={t("settings.license")} value="GPL-3.0" />
      </SettingsList>
    </Page>
  );
}
