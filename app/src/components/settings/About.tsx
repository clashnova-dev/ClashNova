// The "About" group: the version, where the project lives and the way to the help page.
import { appInfo, Image, openUrl, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import { githubUrl, telegramUrl, xUrl } from "../../../../src/constants/domains.ts";
import logo from "../../assets/logo.png";
import { t } from "../../i18n.ts";
import { notify } from "../../stores/notice.ts";
import { openTab } from "../../stores/navigation.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";

const open = (url: string) =>
  void openUrl(url).then(
    result => !result.opened && notify("native.openFailed", "error"),
    error => notify(String(error), "error")
  );

function ExternalButton(props: { label: string; icon: IconName; url: string }) {
  return (
    <Press
      accessibilityLabel={props.label}
      onPress={() => open(props.url)}
      class="group h-8 flex-row items-center gap-2 rounded-field border border-border bg-background px-3 hover:border-accent-text focus-visible:outline-3 focus-visible:outline-ring"
    >
      <Icon name={props.icon} class="size-4 tint-foreground group-hover:tint-accent-text" />
      <Text class="text-body text-foreground group-hover:text-accent-text">{props.label}</Text>
      <Icon name="externalLink" class="size-[15px] tint-foreground group-hover:tint-accent-text" />
    </Press>
  );
}

export function About() {
  return (
    <View role="group" accessibilityLabel={t("settings.about")}>
      <View class="flex-row items-center gap-3">
        <Image src={logo} class="size-11 shrink-0 rounded-field" />
        <View class="gap-0.5">
          <Text class="text-heading font-[650] leading-[1.4] tracking-[-0.02em] text-foreground">ClashNova</Text>
          <Text class="mt-[3px] text-caption leading-[1.6] text-muted-foreground">
            {t("settings.currentVersion", { version: appInfo().version ?? "" })}
          </Text>
        </View>
      </View>
      <View class="mt-[22px] flex-row flex-wrap gap-2">
        <If when={githubUrl}>
          <ExternalButton label="GitHub" icon="github" url={githubUrl} />
        </If>
        <If when={xUrl}>
          <ExternalButton label="X" icon="xBrand" url={xUrl} />
        </If>
        <If when={telegramUrl}>
          <ExternalButton label="Telegram" icon="telegram" url={telegramUrl} />
        </If>
      </View>
      <Press
        accessibilityLabel={t("settings.viewHelp")}
        onPress={() => openTab("help")}
        class="mt-[18px] min-h-[38px] flex-row items-center gap-2 border-t border-line pt-3.5 focus-visible:outline-3 focus-visible:outline-ring"
      >
        <Icon name="help" class="size-[17px] tint-accent-text" />
        <Text class="flex-1 text-body text-accent-text">{t("settings.viewHelp")}</Text>
        <Icon name="arrowRight" class="size-[15px] tint-accent-text" />
      </Press>
    </View>
  );
}
