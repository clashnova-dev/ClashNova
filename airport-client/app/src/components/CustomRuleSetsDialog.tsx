// "User rule sets" (components/CustomRuleSets.vue): the list, and the editor that imports a set
// from an address or a file.
import { computed, Picker, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import type { CustomRuleSet } from "../../../src/lib/custom-rule-sets.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { t, tx } from "../i18n.ts";
import {
  importFromFile,
  importFromUrl,
  refreshRuleSet,
  ruleSetsUpdating,
  type RuleAsset,
} from "../services/custom-rules.ts";
import { confirm } from "../stores/confirmation.ts";
import { commitCustomRuleSets, previewConfig } from "../stores/connection.ts";
import { busy } from "../stores/core.ts";
import { customRuleSets, customRulesError } from "../stores/custom-rules.ts";
import { rawProfile } from "../stores/nodes.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Modal } from "../ui/Modal.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { TextField } from "../ui/TextField.tsx";
import { ToggleSwitch } from "../ui/ToggleSwitch.tsx";

/** The largest file the native import reads. */
const FILE_LIMIT = 8 * 1024 * 1024;
const GROUPS = ["selector", "urltest", "clash-url-test", "clash-fallback", "clash-load-balance"];

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function CustomRuleSetsDialog(props: { open: boolean; onClose: () => void }) {
  const error = signal("");
  const action = signal(false);
  /** `null`: the editor is closed; `""`: a new set; otherwise the set being changed. */
  const editing = signal<string | null>(null);

  /** What the config the core would run offers as targets. */
  const config = computed<any>(() => {
    try {
      return rawProfile() ? JSON.parse(previewConfig([])) : {};
    } catch {
      return {};
    }
  });
  const destinations = computed(() => [
    { value: "direct", label: t("customRules.direct") },
    { value: "select", label: t("customRules.proxyTarget") },
    { value: "reject", label: t("customRules.block") },
    ...((config().outbounds ?? []) as any[])
      .filter(item => !["direct", "select", "block", "dns"].includes(item.tag) && GROUPS.includes(item.type))
      .map(item => ({ value: item.tag as string, label: item.tag as string })),
  ]);
  const replacements = computed(() =>
    ((config().route?.rule_set ?? []) as any[]).map(item => ({ value: item.tag as string, label: item.tag as string }))
  );
  const locked = () => action() || ruleSetsUpdating() || busy();

  async function run(task: () => Promise<void>) {
    if (locked()) return;
    action.set(true);
    error.set("");
    try {
      await task();
    } catch (failure) {
      error.set(reason(failure));
    } finally {
      action.set(false);
    }
  }

  const toggle = (entry: CustomRuleSet, enabled: boolean) =>
    run(() => commitCustomRuleSets(customRuleSets().map(item => (item.id === entry.id ? { ...item, enabled } : item))));

  async function remove(entry: CustomRuleSet) {
    const approved = await confirm({
      title: "customRules.remove",
      body: "customRules.deleteBody",
      confirmLabel: "customRules.remove",
    });
    if (approved) await run(() => commitCustomRuleSets(customRuleSets().filter(item => item.id !== entry.id)));
  }

  const inactive = (entry: CustomRuleSet) =>
    !(entry.mode === "replace" ? replacements() : destinations()).some(item => item.value === entry.target);

  function Line(props: { children: JSX.Element }) {
    return <Text class="truncate text-caption text-muted-foreground">{props.children}</Text>;
  }

  return (
    <>
      <If when={props.open}>
        <Modal open title={t("customRules.title")} size="lg" onClose={props.onClose}>
          <View class="mt-4 min-h-0 flex-1">
            <View class="h-[34px] flex-row items-center justify-between gap-3">
              <Text class="flex-1 text-caption text-muted-foreground">{t("customRules.priority")}</Text>
              <Press
                disabled={locked()}
                onPress={() => editing.set("")}
                class="h-8 flex-row items-center gap-2 rounded-field border border-border px-3 enabled:hover:border-selected-border enabled:hover:bg-hover disabled:opacity-50"
              >
                <Icon name="plus" class="size-[15px] tint-strong" />
                <Text class="text-body text-strong">{t("customRules.add")}</Text>
              </Press>
            </View>
            <If when={error() || customRulesError()}>
              <Text role="alert" class="mt-2 text-body text-danger">
                {tx(error() || customRulesError())}
              </Text>
            </If>
            <If when={!customRuleSets().length}>
              <View role="status" class="items-center gap-3 px-4 py-8">
                <Icon name="files" class="size-6 tint-muted-foreground" />
                <Text class="text-body font-medium text-muted-foreground">{t("customRules.empty")}</Text>
              </View>
            </If>
            <Scroll class="min-h-0 flex-1">
              <View class="gap-3">
                <Each of={customRuleSets()}>
                  {entry => (
                    <View class="gap-2 rounded-card border border-line p-3">
                      <View class="flex-row items-center justify-between gap-3">
                        <Text class="min-w-0 flex-1 truncate text-body font-semibold text-foreground">
                          {entry().name}
                        </Text>
                        <ToggleSwitch
                          checked={entry().enabled}
                          label={t("customRules.enabled")}
                          disabled={locked()}
                          onChange={enabled => void toggle(entry(), enabled)}
                        />
                      </View>
                      <Line>{`${t("customRules.source")}: ${entry().source}`}</Line>
                      <Line>{`${t(entry().mode === "replace" ? "customRules.replace" : "customRules.route")} · ${entry().target}`}</Line>
                      <Line>
                        {`${t("customRules.size")}: ${(entry().size / 1024).toFixed(1)} KiB · ${t("customRules.updated")}: ${new Date(entry().updatedAt).toLocaleString()}`}
                      </Line>
                      <If when={entry().enabled && inactive(entry())}>
                        <Text role="status" class="text-caption text-muted-foreground">
                          {t("customRules.noTarget")}
                        </Text>
                      </If>
                      <View class="flex-row flex-wrap gap-2">
                        <Button
                          label={t("customRules.edit")}
                          disabled={locked()}
                          onPress={() => editing.set(entry().id)}
                        />
                        <If when={entry().remote}>
                          <Button
                            label={t("customRules.refresh")}
                            disabled={locked()}
                            onPress={() => void run(() => refreshRuleSet(entry().id))}
                          />
                        </If>
                        <Button
                          label={t(entry().mode === "replace" ? "customRules.reset" : "customRules.remove")}
                          disabled={locked()}
                          onPress={() => void remove(entry())}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        </Modal>
      </If>
      <If when={props.open && editing() !== null}>
        <RuleSetEditor
          id={editing()!}
          destinations={destinations()}
          replacements={replacements()}
          locked={locked()}
          run={run}
          error={error()}
          onClose={() => editing.set(null)}
        />
      </If>
    </>
  );
}

type Option = { value: string; label: string };

/** Mounted while open, so that its fields start from the set being changed. */
function RuleSetEditor(props: {
  id: string;
  destinations: Option[];
  replacements: Option[];
  locked: boolean;
  error: string;
  run: (task: () => Promise<void>) => Promise<void>;
  onClose: () => void;
}) {
  const entry = untracked(() => customRuleSets().find(item => item.id === props.id));
  const name = signal(entry?.name ?? "");
  const url = signal(entry?.remote ? entry.source : "");
  const mode = signal<"route" | "replace">(entry?.mode ?? "route");
  const target = signal(entry?.target ?? "direct");
  const hours = signal(String(entry?.intervalHours ?? 0));
  const viaProxy = signal(entry?.viaProxy ?? false);
  const asset = signal<RuleAsset | null>(entry ?? null);

  const targets = () => {
    const values = mode() === "replace" ? props.replacements : props.destinations;
    return values.some(item => item.value === target()) ? values : [{ value: target(), label: target() }, ...values];
  };

  const pick = () =>
    props.run(async () => {
      const [picked] = await Picker.pickFiles({
        filters: [{ name: "Rule sets", extensions: ["srs", "json", "jsonc", "yaml", "yml", "txt", "list", "mrs"] }],
        maxSize: FILE_LIMIT,
      });
      if (!picked) return;
      if (!picked.file) throw new Error("customRules.tooLarge");
      const bytes = new Uint8Array(await picked.file.arrayBuffer());
      const result = await importFromFile(picked.name, bytes);
      asset.set(result);
      url.set("");
      if (!name()) name.set(result.source);
    });

  const save = () =>
    props.run(async () => {
      if (!name().trim()) throw new Error("customRules.name");
      const address = url().trim();
      const interval = address ? Number(hours()) : 0;
      if (!(interval >= 0 && interval <= 720)) throw new Error("customRules.interval");
      let data = asset();
      if (address && (address !== data?.source || !props.id)) data = await importFromUrl(address, viaProxy());
      if (!data) throw new Error("customRules.invalidFile");
      const sets = customRuleSets();
      const previous = sets.find(item => item.id === props.id);
      const next: CustomRuleSet = {
        ...data,
        id: props.id || crypto.randomUUID(),
        name: name().trim(),
        enabled: previous?.enabled ?? true,
        remote: !!address,
        source: address || data.source,
        mode: mode(),
        target: target(),
        intervalHours: interval,
        viaProxy: viaProxy(),
        updatedAt: previous?.digest === data.digest ? previous.updatedAt : Date.now(),
      };
      await commitCustomRuleSets(
        previous ? sets.map(item => (item.id === previous.id ? next : item)) : [...sets, next]
      );
      props.onClose();
    });

  // Return in a field saves, unless the button below is off.
  const submit = () => {
    if (!props.locked && target()) void save();
  };

  function Choice(props: { label: MessageKey; value: string; options: Option[]; onChange: (value: string) => void }) {
    return (
      <View class="gap-2">
        <Text class="text-body font-[550] text-foreground">{t(props.label)}</Text>
        <SelectMenu
          value={props.value}
          label={t(props.label)}
          options={props.options}
          class="w-full min-w-0"
          onChange={props.onChange}
        />
      </View>
    );
  }

  return (
    <Modal open title={t(props.id ? "customRules.edit" : "customRules.add")} size="md" onClose={props.onClose}>
      <Scroll class="mt-4 min-h-0 flex-1">
        <View class="gap-3" disabled={props.locked}>
          <TextField
            label={t("customRules.name")}
            value={name()}
            placeholder=""
            maxLength={100}
            onChange={name.set}
            onSubmit={submit}
          />
          <TextField
            label={t("customRules.url")}
            value={url()}
            placeholder="https://…/rules.srs"
            keyboardType="url"
            onChange={url.set}
            onSubmit={submit}
          />
          <View class="flex-row items-center justify-between gap-3">
            <Button label={t("customRules.file")} disabled={props.locked} onPress={() => void pick()} />
            <If when={asset() && !url()}>
              <Text class="min-w-0 flex-1 truncate text-right text-body text-foreground">{asset()!.source}</Text>
            </If>
          </View>
          <Choice
            label="customRules.mode"
            value={mode()}
            options={[
              { value: "route", label: t("customRules.route") },
              { value: "replace", label: t("customRules.replace") },
            ]}
            onChange={value => {
              mode.set(value as "route" | "replace");
              target.set(value === "replace" ? (props.replacements[0]?.value ?? "") : "direct");
            }}
          />
          <Choice label="customRules.target" value={target()} options={targets()} onChange={target.set} />
          <If when={url()}>
            <TextField
              label={t("customRules.interval")}
              value={hours()}
              placeholder="0"
              keyboardType="numeric"
              onChange={hours.set}
              onSubmit={submit}
            />
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-body text-foreground">{t("customRules.proxy")}</Text>
              <ToggleSwitch checked={viaProxy()} label={t("customRules.proxy")} onChange={viaProxy.set} />
            </View>
          </If>
          <If when={props.error}>
            <Text role="alert" class="text-body text-danger">
              {tx(props.error)}
            </Text>
          </If>
        </View>
      </Scroll>
      <View class="mt-4 flex-row justify-end">
        <Button
          variant="primary"
          label={t("customRules.save")}
          disabled={props.locked || !target()}
          onPress={() => void save()}
        />
      </View>
    </Modal>
  );
}
