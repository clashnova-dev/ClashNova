// `RuleSetFormPage` of lib/pages/rule_sets_page.dart: a rule set from an address or a picked file.
import { keyboardFrame, safeAreaInsets, Scroll, signal, View } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { Page } from "../components/Page.tsx";
import { Switch } from "../components/Switch.tsx";
import { TextField } from "../components/TextField.tsx";
import { FilledButton, Gap } from "../components/ui.tsx";
import { suggestTag, type RuleSet } from "../core/index.ts";
import { AppError } from "../errors.ts";
import { t } from "../i18n.ts";
import { nav, type Route } from "../nav.ts";
import { addRuleSet, fetchRuleSet, fileLabel } from "../stores/ruleSets.ts";
import { httpsUrl } from "../services/http.ts";
import { ruleErrorText } from "./RuleSets.tsx";

const actions: [RuleSet["action"], string][] = [
  ["proxy", "settings.rulesProxy"],
  ["direct", "settings.rulesDirect"],
  ["reject", "settings.rulesReject"],
];

const intervals: [number, string][] = [
  [0, "settings.rulesManual"],
  [24, "settings.rulesDaily"],
  [168, "settings.rulesWeekly"],
];

export function RuleSetFormPage(props: { route: Extract<Route, { name: "ruleSetForm" }> }) {
  const insets = safeAreaInsets();
  const file = props.route.file;
  const name = signal(file?.name.replace(/\.[^.]+$/, "") ?? "");
  const tag = signal(file ? suggestTag(file.name) : "");
  const url = signal("");
  const action = signal<RuleSet["action"]>("proxy");
  const interval = signal(0);
  const viaProxy = signal(false);
  const saving = signal(false);
  const error = signal<string | null>(null);

  const save = async () => {
    if (saving()) return;
    saving.set(true);
    error.set(null);
    try {
      let bytes = file?.bytes;
      let label = file?.name ?? "";
      let source = label;
      if (!file) {
        const address = httpsUrl(url());
        if (!address) throw new AppError("settings.rulesBadUrl");
        label = fileLabel(address);
        source = address.href;
        bytes = await fetchRuleSet(address, viaProxy());
        if (!tag().trim()) tag.set(suggestTag(label));
        if (!name().trim()) name.set(suggestTag(label));
      }
      await addRuleSet(
        {
          name: name(),
          tag: tag(),
          fileLabel: label,
          source,
          remote: !file,
          intervalHours: file ? 0 : interval(),
          viaProxy: viaProxy(),
          action: action(),
        },
        bytes!
      );
      // Nothing if the user has left the page meanwhile.
      nav.remove(props.route);
    } catch (failure) {
      error.set(ruleErrorText(failure));
    } finally {
      saving.set(false);
    }
  };

  return (
    <Page title={t(file ? "settings.rulesAddFile" : "settings.rulesAddUrl")} back>
      <Scroll style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 8,
            paddingBottom: 28 + Math.max(insets().bottom, keyboardFrame().height),
          }}
        >
          <If when={!file}>
            <TextField
              label={t("settings.rulesUrl")}
              floating
              keyboardType="url"
              value={url()}
              onChange={value => url.set(value)}
            />
            <Gap height={12} />
          </If>
          <TextField label={t("settings.rulesName")} floating value={name()} onChange={value => name.set(value)} />
          <Gap height={12} />
          <TextField label={t("settings.rulesTag")} floating value={tag()} onChange={value => tag.set(value)} />
          <Gap height={16} />
          <Label class="text-muted-foreground" text={t("settings.rulesAction")} size={13} />
          <Each of={actions}>
            {item => (
              <Option label={t(item()[1])} selected={action() === item()[0]} onPress={() => action.set(item()[0])} />
            )}
          </Each>
          <If when={!file}>
            <Label class="text-muted-foreground" text={t("settings.rulesInterval")} size={13} />
            <Each of={intervals}>
              {item => (
                <Option label={t(item()[1])} selected={interval() === item()[0]} onPress={() => interval.set(item()[0])} />
              )}
            </Each>
            <View class="flex-row items-center" style={{ minHeight: 56 }}>
              <View class="flex-1">
                {/* A ListTile title keeps bodyLarge's spacing. */}
                <Label class="text-foreground" text={t("settings.rulesViaProxy")} size={15} spacing={0.5} />
              </View>
              <Switch full value={viaProxy()} label={t("settings.rulesViaProxy")} onChange={value => viaProxy.set(value)} />
            </View>
          </If>
          <If when={error()}>
            <Gap height={8} />
            <Label class="text-bad" text={error()!} size={13} />
          </If>
          <Gap height={12} />
          <FilledButton label={t("common.save")} disabled={saving()} onPress={() => void save()} />
        </View>
      </Scroll>
    </Page>
  );
}

function Option(props: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityState={{ selected: props.selected }}
      onPress={() => props.onPress()}
      class="flex-row items-center active:bg-hover"
      style={{ paddingVertical: 10 }}
    >
      <View class="flex-1">
        <Label
          class={props.selected ? "text-primary" : "text-foreground"}
          text={props.label}
          weight={props.selected ? "600" : "500"}
        />
      </View>
      <If when={props.selected}>
        <Icon name="circleCheck" size={18} class="tint-primary" />
      </If>
    </View>
  );
}
