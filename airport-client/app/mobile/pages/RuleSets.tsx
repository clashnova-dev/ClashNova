// lib/pages/rule_sets_page.dart: the user's rule sets.
import { Picker, safeAreaInsets, Scroll, signal, View } from "nsh";
import { Label } from "../components/Label.tsx";
import { Page, TextButton } from "../components/Page.tsx";
import { showSnackBar } from "../components/SnackBar.tsx";
import { Switch } from "../components/Switch.tsx";
import { Divider, Gap, OutlinedButton } from "../components/ui.tsx";
import type { RuleSet } from "../core/index.ts";
import { AppError } from "../errors.ts";
import { t } from "../i18n.ts";
import { nav } from "../nav.ts";
import { busy, formatBytes } from "../stores/app.ts";
import {
  maxRuleSetBytes,
  refreshRuleSet,
  removeRuleSet,
  ruleSets,
  setRuleSetEnabled,
} from "../stores/ruleSets.ts";

/** What the rule-set pages show for a failure: the errors that are worded, else that it did not apply. */
export function ruleErrorText(error: unknown): string {
  return error instanceof AppError ? t(error.key, error.params) : t("settings.rulesApplyFailed");
}

export function RuleSetsPage() {
  const insets = safeAreaInsets();
  const working = signal(false);

  const run = async (action: () => Promise<void>) => {
    if (working()) return;
    working.set(true);
    try {
      await action();
    } catch (error) {
      showSnackBar(ruleErrorText(error));
    } finally {
      working.set(false);
    }
  };

  const pickFile = async () => {
    const [picked] = await Picker.pickFiles({
      filters: [{ name: "rule-set", extensions: ["srs", "json", "dat", "mmdb"] }],
      maxSize: maxRuleSetBytes,
    });
    if (!picked) return;
    // A file over the limit comes without its bytes; saving it says it is unsupported.
    const bytes = picked.file ? new Uint8Array(await picked.file.arrayBuffer()) : new Uint8Array(0);
    nav.push({ name: "ruleSetForm", file: { name: picked.name, bytes } });
  };

  return (
    <Page title={t("settings.rules")} back>
      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 + insets().bottom }}>
          <Label class="text-muted-foreground" text={t("settings.rulesEmptyHint")} size={13} />
          <Gap height={12} />
          <OutlinedButton label={t("settings.rulesAddUrl")} icon="link" onPress={() => nav.push({ name: "ruleSetForm" })} />
          <Gap height={8} />
          <OutlinedButton label={t("settings.rulesAddFile")} icon="fileUp" onPress={() => void pickFile().catch(() => {})} />
          <Gap height={16} />
          <If
            when={ruleSets().length > 0}
            else={
              <View class="items-center" style={{ paddingVertical: 24 }}>
                <Label class="text-foreground" text={t("settings.rulesEmpty")} weight="600" style={{ textAlign: "center" }} />
              </View>
            }
          >
            <Each of={ruleSets()} key={set => set.id}>
              {set => <Row set={set()} disabled={busy() || working()} run={run} />}
            </Each>
          </If>
        </View>
      </Scroll>
    </Page>
  );
}

function Row(props: { set: RuleSet; disabled: boolean; run: (action: () => Promise<void>) => Promise<void> }) {
  return (
    <View style={{ paddingTop: 10, paddingBottom: 10 }}>
      <View class="flex-row items-center">
        <View class="flex-1">
          <Label class="truncate text-foreground" text={props.set.name} size={15} weight="600" />
        </View>
        <Switch
          full
          value={props.set.enabled}
          label={props.set.name}
          disabled={props.disabled}
          onChange={value => void props.run(() => setRuleSetEnabled(props.set.id, value))}
        />
      </View>
      <Label class="text-muted-foreground" text={`${props.set.tag} · ${formatBytes(props.set.size)}`} size={12} />
      <Gap height={4} />
      <View class="flex-row">
        <If when={props.set.remote}>
          <TextButton
            label={t("settings.rulesUpdate")}
            onPress={() => {
              if (!props.disabled) void props.run(() => refreshRuleSet(props.set.id));
            }}
          />
        </If>
        <TextButton
          label={t("settings.rulesReset")}
          onPress={() => {
            if (!props.disabled) void props.run(() => removeRuleSet(props.set.id));
          }}
        />
      </View>
      <Divider />
    </View>
  );
}
