// "Edit rules" (components/ProfileRulesDialog.vue): adds, changes and removes the simple rules of
// the subscription's own route.rules. Anything the form cannot say is kept as it is.
import { linkedSignal, List, signal, Text, untracked, View } from "nsh";
import { Button as Press, Input } from "nsh/base";
import {
  openRuleEntries,
  ruleCode,
  RULE_POLICIES,
  RULE_TYPES,
  saveRuleEntries,
  validRuleValue,
  type RuleEntry,
  type RulePolicy,
  type UiRule,
} from "../../../src/lib/route-rules.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { t, tx } from "../i18n.ts";
import { profiles, saveExternalRules } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Modal } from "../ui/Modal.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { tip } from "../ui/tip.tsx";

const field =
  "h-8 px-3 rounded-field border bg-background text-body text-foreground focus:border-selected-border placeholder:text-muted-foreground";

/** Mounted while the dialog is open, so that each opening starts from what is saved. */
export function ProfileRulesDialog(props: { profileId: string; onClose: () => void }) {
  const id = untracked(() => props.profileId);
  const error = signal("");
  const entries: RuleEntry[] = untracked(() => {
    try {
      const config = JSON.parse(profiles().find(profile => profile.id === id)!.raw);
      return openRuleEntries(Array.isArray(config?.route?.rules) ? config.route.rules : []);
    } catch {
      error.set("error.subscriptionNotSingBox");
      return [];
    }
  });
  const rules = signal<UiRule[]>(entries.flatMap(entry => (entry.editable ? [{ ...entry.editable }] : [])));
  const filter = signal("");
  const busy = signal(false);
  const type = signal<string>("domain_suffix");
  const value = signal("");
  const policy = signal<RulePolicy>("direct");
  const editing = signal<string | null>(null);
  const invalid = linkedSignal(() => {
    value();
    return false;
  });

  const shown = () => {
    const wanted = filter().trim().toLowerCase();
    return wanted
      ? rules().filter(
          rule => rule.value.toLowerCase().includes(wanted) || ruleCode(rule.type).toLowerCase().includes(wanted)
        )
      : rules();
  };

  function reset() {
    type.set("domain_suffix");
    value.set("");
    policy.set("direct");
    editing.set(null);
  }

  function submit() {
    if (!validRuleValue(type(), value())) return invalid.set(true);
    const next = { type: type(), value: value().trim(), policy: policy() };
    rules.set(
      editing()
        ? rules().map(rule => (rule.id === editing() ? { ...rule, ...next } : rule))
        : [...rules(), { id: crypto.randomUUID(), ...next }]
    );
    reset();
  }

  function edit(rule: UiRule) {
    type.set(rule.type);
    value.set(rule.value);
    policy.set(rule.policy);
    editing.set(rule.id);
  }

  function remove(ruleId: string) {
    rules.set(rules().filter(rule => rule.id !== ruleId));
    if (editing() === ruleId) reset();
  }

  async function save() {
    if (busy()) return;
    error.set("");
    busy.set(true);
    try {
      await saveExternalRules(id, saveRuleEntries(entries, rules()));
      props.onClose();
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.set(false);
    }
  }

  const option = (key: MessageKey, code: string) => `${t(key)} (${code})`;

  function Field(props: { label: MessageKey; weight: number; children: import("nsh").JSX.Element }) {
    return (
      <View class="min-w-0 gap-[7px]" style={{ flexGrow: props.weight, flexBasis: 0 }}>
        <Text class="text-body font-[550] text-strong">{t(props.label)}</Text>
        {props.children}
      </View>
    );
  }

  function RowButton(props: { icon: "pencil" | "trash"; label: MessageKey; danger?: boolean; onPress: () => void }) {
    return (
      <Press
        accessibilityLabel={t(props.label)}
        tooltip={tip(t(props.label))}
        onPress={() => props.onPress()}
        class={`group size-[30px] items-center justify-center rounded-field border border-border bg-background ${props.danger ? "enabled:hover:border-danger-border enabled:hover:bg-danger-bg" : "enabled:hover:border-selected-border enabled:hover:bg-hover"}`}
      >
        <Icon
          name={props.icon}
          class={`size-[15px] tint-muted-foreground ${props.danger ? "group-hover:tint-danger" : "group-hover:tint-accent-text"}`}
        />
      </Press>
    );
  }

  return (
    <Modal open title={t("rules.edit")} size="lg" busy={busy()} onClose={props.onClose}>
      <View class="mt-4 min-h-0 flex-1 gap-3.5">
        <Text class="text-body leading-[1.5] text-muted-foreground">{t("rules.editHint")}</Text>
        <View class="flex-row flex-wrap items-end gap-3">
          <Field label="rules.fieldType" weight={1.45}>
            <SelectMenu
              value={type()}
              label={t("rules.fieldType")}
              options={RULE_TYPES.map(item => ({ value: item.key, label: option(item.nameKey, item.code) }))}
              class="w-full min-w-0"
              onChange={next => type.set(next)}
            />
          </Field>
          <Field label="rules.fieldContent" weight={1}>
            <Input
              value={value()}
              placeholder="example.com"
              accessibilityLabel={t("rules.fieldContent")}
              autoCorrect={false}
              autoCapitalize="none"
              submitBehavior="submit"
              onSubmit={submit}
              onChange={event => value.set(event.value)}
              class={`${field} ${invalid() ? "border-danger" : "border-border"}`}
            />
          </Field>
          <Field label="rules.fieldPolicy" weight={1.05}>
            <SelectMenu
              value={policy()}
              label={t("rules.fieldPolicy")}
              options={RULE_POLICIES.map(item => ({ value: item.value, label: option(item.nameKey, item.code) }))}
              class="w-full min-w-0"
              onChange={next => policy.set(next as RulePolicy)}
            />
          </Field>
          <If when={invalid()}>
            <Text role="alert" class="basis-full text-caption text-danger">
              {t("rules.contentInvalid")}
            </Text>
          </If>
          <View class="flex-row items-center justify-end gap-2.5">
            <If when={editing()}>
              <Button label={t("rules.cancelEdit")} onPress={reset} />
            </If>
            <Button
              variant="primary"
              class="px-[18px]"
              label={t(editing() ? "rules.updateRule" : "rules.addRule")}
              onPress={submit}
            />
          </View>
        </View>
        <View class="min-h-[180px] flex-1 rounded-field border border-border bg-background p-2.5">
          <Input
            value={filter()}
            placeholder={t("rules.filter")}
            accessibilityLabel={t("rules.filter")}
            autoCorrect={false}
            autoCapitalize="none"
            onChange={event => filter.set(event.value)}
            class={`${field} border-border`}
          />
          <If
            when={shown().length}
            else={
              <View class="flex-1 items-center justify-center p-4">
                <Text class="text-center text-body leading-[1.5] text-muted-foreground">{t("rules.editEmpty")}</Text>
              </View>
            }
          >
            <List
              each={shown()}
              keyExtractor={(rule: UiRule) => rule.id}
              estimatedItemSize={58}
              class="mt-2.5 min-h-0 flex-1"
            >
              {rule => (
                <View class="pb-2">
                  <View
                    class={`flex-row items-center gap-2 rounded-field border py-[9px] pl-3 pr-2.5 ${rule().id === editing() ? "border-selected-border bg-selected" : "border-transparent bg-surface"}`}
                  >
                    <View class="min-w-0 flex-1 flex-row items-center gap-2">
                      <Text class="shrink truncate text-body font-medium text-foreground" tooltip={tip(rule().value)}>
                        {rule().value}
                      </Text>
                      <View class="shrink-0 rounded-control border border-border px-[7px] py-px">
                        <Text class="text-caption text-muted-foreground">{ruleCode(rule().type)}</Text>
                      </View>
                    </View>
                    <RowButton icon="pencil" label="common.edit" onPress={() => edit(rule())} />
                    <RowButton icon="trash" label="rules.deleteRule" danger onPress={() => remove(rule().id)} />
                  </View>
                </View>
              )}
            </List>
          </If>
        </View>
      </View>
      <If when={error()}>
        <Text role="alert" class="mt-3 text-body text-danger">
          {tx(error())}
        </Text>
      </If>
      <View class="mt-4 flex-row items-center justify-end gap-2.5">
        <Text class="mr-auto text-body text-muted-foreground">{t("rules.count", { count: rules().length })}</Text>
        <Button label={t("common.cancel")} disabled={busy()} onPress={props.onClose} />
        <Button
          variant="primary"
          label={busy() ? t("connections.generating") : t("lan.save")}
          disabled={busy()}
          onPress={() => void save()}
        />
      </View>
    </Modal>
  );
}
