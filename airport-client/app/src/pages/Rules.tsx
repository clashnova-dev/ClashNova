// The rules view of the connections page (src/pages/rules in the Tauri shell): every rule of the
// config the core would run, in match order, with where each came from.
import { cleanup, computed, linkedSignal, List, Scroll, signal, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import { liveAppPolicyRules } from "../../../src/lib/app-policies.ts";
import { connectionSearch, type SearchOptions } from "../../../src/lib/connection-search.ts";
import { applyCustomRuleSets } from "../../../src/lib/custom-rule-sets.ts";
import { ruleGroups, rulePage, type RuleGroup, type RuleRow, type RuleSource } from "../../../src/lib/rule-viewer.ts";
import { builtinRouteRules, usesBuiltinRouting } from "../../../src/lib/routing-rules.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { CustomRuleSetsDialog } from "../components/CustomRuleSetsDialog.tsx";
import { ProfileRulesDialog } from "../components/ProfileRulesDialog.tsx";
import { t, tx } from "../i18n.ts";
import { previewConfig, setRuleToggle } from "../stores/connection.ts";
import { customRuleSets } from "../stores/custom-rules.ts";
import { openTab } from "../stores/navigation.ts";
import { connectionNodeNames, rawProfile, selectedNodeName } from "../stores/nodes.ts";
import { appPolicies } from "../stores/policies.ts";
import { adBlock, chinaGeosite, routeMode } from "../stores/preferences.ts";
import { activeId, profiles } from "../stores/subscriptions.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { SearchField } from "../ui/SearchField.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { tip } from "../ui/tip.tsx";
import { ToggleSwitch } from "../ui/ToggleSwitch.tsx";

const PAGE = 100;
const ROW = 40.5;
const TABLE_MIN_WIDTH = 570;

const sourceKeys: Record<RuleSource, MessageKey> = {
  user: "customRules.title",
  application: "rules.application",
  builtin: "rules.builtin",
  subscription: "rules.subscription",
  fallback: "rules.fallback",
};
const sources = Object.keys(sourceKeys) as RuleSource[];

type Data = { groups: RuleGroup[]; error: string; builtinRouting: boolean };

export function RulesView() {
  const query = signal("");
  const applied = signal("");
  const options = signal<SearchOptions>({ caseSensitive: false, wholeWord: false, regex: false });
  const source = signal<RuleSource | "all">("all");
  const tableWidth = signal(0);
  const setsOpen = signal(false);
  const editing = signal<string | null>(null);

  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(timer));
  const type = (value: string) => {
    query.set(value);
    clearTimeout(timer);
    timer = setTimeout(() => applied.set(value), 120);
  };

  const data = computed<Data>(() => {
    if (!rawProfile()) return { groups: [], error: "", builtinRouting: false };
    try {
      const config = JSON.parse(previewConfig());
      const base = JSON.parse(previewConfig([]));
      const custom = applyCustomRuleSets(base, customRuleSets(), routeMode() === "rule");
      const builtinRouting = usesBuiltinRouting(true, JSON.parse(rawProfile()).route);
      return {
        builtinRouting,
        groups: ruleGroups(
          config.route?.rules,
          config.route?.final,
          liveAppPolicyRules(appPolicies()).length,
          builtinRouteRules(routeMode() === "rule" && builtinRouting, {
            chinaGeosite: chinaGeosite(),
            adBlock: adBlock(),
          }).length,
          custom.count,
          custom.tags
        ),
        error: "",
      };
    } catch (error) {
      return { groups: [], error: String(error), builtinRouting: false };
    }
  });
  const names = computed(connectionNodeNames);
  const target = (value: string) =>
    value === "select"
      ? selectedNodeName() || t("connections.selector")
      : value === "reject"
        ? t("connections.blockShort")
        : names()[value] || value;
  const search = computed(() => connectionSearch(applied(), options()));
  // Back to the first page whenever what is listed changes.
  const page = linkedSignal(() => {
    data();
    applied();
    options();
    source();
    return 1;
  });
  const result = computed(() => {
    const matcher = search();
    const matches = applied().trim()
      ? (row: RuleRow) =>
          !matcher.error &&
          matcher.matches([row.kind, row.value, row.target, target(row.target), t(sourceKeys[row.source])].join(" "))
      : undefined;
    return rulePage(data().groups, page(), PAGE, source(), matches);
  });
  const current = () => Math.min(page(), result().pages);
  const external = () => profiles().find(profile => profile.id === activeId());
  const showTable = () => Boolean(rawProfile() && !data().error && result().rows.length);
  const width = () => Math.max(tableWidth(), TABLE_MIN_WIDTH);

  function HeadCell(props: { text: MessageKey; class: string }) {
    return (
      <View class={`min-w-0 px-3.5 ${props.class}`}>
        <Text class="truncate text-caption font-medium text-muted-foreground">{t(props.text)}</Text>
      </View>
    );
  }

  function Cell(props: { text: string; hint?: string; class: string }) {
    return (
      <View class={`min-w-0 px-3.5 ${props.class}`} tooltip={tip(props.hint ?? props.text)}>
        <Text class="truncate text-body leading-[18px] text-foreground">{props.text}</Text>
      </View>
    );
  }

  function Toggle(props: { text: MessageKey; checked: boolean; onChange: (checked: boolean) => void }) {
    return (
      <View class="flex-row items-center gap-2">
        <ToggleSwitch small checked={props.checked} label={t(props.text)} onChange={props.onChange} />
        <Press focusable={false} onPress={() => props.onChange(!props.checked)}>
          <Text class="text-body text-foreground">{t(props.text)}</Text>
        </Press>
      </View>
    );
  }

  function PageButton(props: { icon: IconName; label: MessageKey; disabled: boolean; onPress: () => void }) {
    return (
      <Press
        disabled={props.disabled}
        accessibilityLabel={t(props.label)}
        tooltip={tip(t(props.label))}
        onPress={() => props.onPress()}
        class="size-7 items-center justify-center rounded-field enabled:hover:bg-hover disabled:opacity-50"
      >
        <Icon name={props.icon} class="size-4 tint-strong" />
      </Press>
    );
  }

  return (
    <View class="min-h-0 flex-1">
      <If when={data().error}>
        <Text role="alert" class="mt-2 text-body text-danger">
          {tx(data().error)}
        </Text>
      </If>
      <View class="flex-row flex-wrap items-center gap-2.5 border-b border-line p-3">
        <SearchField
          class="min-w-[180px] grow basis-[200px]"
          value={query()}
          label={t("rules.search")}
          placeholder={t("rules.search")}
          options={options()}
          onOptions={options.set}
          invalid={search().error}
          onChange={type}
        />
        <SelectMenu
          value={source()}
          label={t("rules.source")}
          options={[
            { value: "all", label: t("rules.allSources") },
            ...sources.map(value => ({ value, label: t(sourceKeys[value]) })),
          ]}
          class="ml-auto w-[160px] min-w-[140px]"
          small
          onChange={value => source.set(value as RuleSource | "all")}
        />
        <Press
          onPress={() => setsOpen.set(true)}
          class="h-8 justify-center rounded-field border border-border bg-background px-3 enabled:hover:border-selected-border enabled:hover:bg-hover"
        >
          <Text class="text-body text-strong">{t("customRules.title")}</Text>
        </Press>
        <If when={external()}>
          <Press
            onPress={() => editing.set(external()!.id)}
            class="h-8 flex-row items-center gap-1.5 rounded-field border border-border bg-background px-3 enabled:hover:border-selected-border enabled:hover:bg-hover"
          >
            <Icon name="pencil" class="size-[15px] tint-strong" />
            <Text class="text-body text-strong">{t("rules.edit")}</Text>
          </Press>
        </If>
      </View>
      <If when={data().builtinRouting && routeMode() === "rule"}>
        <View class="flex-row flex-wrap gap-4 border-b border-line px-3 py-2.5">
          <Toggle
            text="rules.chinaGeosite"
            checked={chinaGeosite()}
            onChange={value => void setRuleToggle("chinaGeosite", value)}
          />
          <Toggle text="rules.adBlock" checked={adBlock()} onChange={value => void setRuleToggle("adBlock", value)} />
        </View>
      </If>
      <If when={search().error}>
        <Text role="alert" class="px-3 py-2 text-caption text-danger">
          {t("connections.invalidRegex")}
        </Text>
      </If>
      <View class="min-h-0 flex-1" onLayout={event => tableWidth.set(event.bounds.size.width)}>
        <If
          when={showTable()}
          else={
            <View class="min-h-0 flex-1 items-center justify-center gap-2 p-6">
              <Icon name="route" class="size-[25px] tint-muted-foreground" />
              <Text class="max-w-[360px] text-center text-body text-muted-foreground">
                {t(!rawProfile() ? "rules.needSubscription" : data().error ? "rules.invalidConfig" : "rules.noMatches")}
              </Text>
              <If when={!rawProfile()}>
                <Press
                  onPress={() => openTab("sub")}
                  class="h-8 justify-center rounded-field border border-border px-3 enabled:hover:border-selected-border enabled:hover:bg-hover"
                >
                  <Text class="text-caption text-strong">{t("nav.subscriptions")}</Text>
                </Press>
              </If>
            </View>
          }
        >
          <Scroll horizontal class="min-h-0 flex-1">
            <View class="h-full" style={{ width: width() }}>
              <View class="h-[39px] flex-row items-center border-b border-line bg-surface">
                <HeadCell text="rules.type" class="w-[145px]" />
                <HeadCell text="rules.content" class="flex-1" />
                <HeadCell text="rules.target" class="w-[130px]" />
                <HeadCell text="rules.source" class="w-[110px]" />
              </View>
              <List
                each={result().rows}
                keyExtractor={(row: RuleRow) => row.id}
                estimatedItemSize={ROW}
                class="min-h-0 flex-1"
              >
                {row => (
                  <View class="h-[40.5px] flex-row items-center border-b border-line hover:bg-hover">
                    <Cell text={row().kind} hint={t("rules.groupOrder", { order: row().order })} class="w-[145px]" />
                    <Cell text={row().value} class="flex-1" />
                    <Cell text={target(row().target)} class="w-[130px]" />
                    <Cell text={t(sourceKeys[row().source])} class="w-[110px]" />
                  </View>
                )}
              </List>
            </View>
          </Scroll>
        </If>
      </View>
      <View class="flex-row flex-wrap items-center justify-between gap-3 border-t border-line px-3 py-[9px]">
        <Text role="status" class="text-caption text-muted-foreground">
          {t("rules.resultCount", { count: result().total })}
        </Text>
        <View class="flex-row items-center gap-[5px]" accessibilityLabel={t("rules.pagination")}>
          <PageButton
            icon="chevronsLeft"
            label="rules.firstPage"
            disabled={current() <= 1}
            onPress={() => page.set(1)}
          />
          <PageButton
            icon="chevronLeft"
            label="rules.previousPage"
            disabled={current() <= 1}
            onPress={() => page.set(current() - 1)}
          />
          <Text class="px-1.5 text-caption tabular-nums text-muted-foreground">
            {t("rules.pageOf", { page: current(), pages: result().pages })}
          </Text>
          <PageButton
            icon="chevronRight"
            label="rules.nextPage"
            disabled={current() >= result().pages}
            onPress={() => page.set(current() + 1)}
          />
          <PageButton
            icon="chevronsRight"
            label="rules.lastPage"
            disabled={current() >= result().pages}
            onPress={() => page.set(result().pages)}
          />
        </View>
      </View>

      <CustomRuleSetsDialog open={setsOpen()} onClose={() => setsOpen.set(false)} />
      <If when={editing()}>
        <ProfileRulesDialog profileId={editing()!} onClose={() => editing.set(null)} />
      </If>
    </View>
  );
}
