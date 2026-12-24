// The open groups of the settings page (pages/settings/index.scss): a title, then rows separated by
// hairlines; spacing alone separates the groups.
import { Text, View, windowSize, type JSX } from "nsh";
import { Input } from "nsh/base";
import { HelpTip } from "../../ui/HelpTip.tsx";

export function Card(props: { title: string; children: JSX.Element }) {
  return (
    <View role="group" accessibilityLabel={props.title} class="min-w-0">
      <Text class="mb-1 text-title font-[650] leading-[22px] text-foreground" role="header">
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

export function Note(props: { text: string; role?: "status" }) {
  return (
    <Text role={props.role} class="mt-[3px] max-w-[540px] text-caption leading-[1.6] text-muted-foreground">
      {props.text}
    </Text>
  );
}

export function Failure(props: { text: string }) {
  return (
    <Text role="alert" class="pb-2.5 text-caption leading-[1.6] text-danger">
      {props.text}
    </Text>
  );
}

export function SettingRow(props: {
  label: string;
  help?: string;
  /** A muted line under the label. */
  note?: string;
  /** The first row under a title has no hairline. */
  first?: boolean;
  /** For a tall control, such as the excluded networks. */
  alignTop?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      class={`min-h-[52px] flex-row justify-between py-2.5 ${windowSize().width <= 900 ? "gap-3.5" : "gap-5"} ${props.first ? "" : "border-t border-line"} ${props.alignTop ? "items-start" : "items-center"}`}
    >
      <View class="min-w-0 shrink">
        <View class="flex-row items-center">
          <Text class="shrink text-body font-medium text-foreground">{props.label}</Text>
          <If when={props.help}>
            <HelpTip text={props.help!} />
          </If>
        </View>
        <If when={props.note}>
          <Note text={props.note!} role="status" />
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** A number typed into a settings row (`.port-input`). */
export function NumberInput(props: {
  label: string;
  value: string;
  disabled?: boolean;
  /** 80px, for a small count. */
  narrow?: boolean;
  onChange: (value: string) => void;
  /** Leaving the field or pressing return. */
  onCommit?: () => void;
  /** Pressing return in a field of a form. */
  onSubmit?: () => void;
}) {
  return (
    <Input
      value={props.value}
      accessibilityLabel={props.label}
      readonly={props.disabled}
      keyboardType="numeric"
      autoCorrect={false}
      autoCapitalize="none"
      submitBehavior="blurAndSubmit"
      onChange={event => props.onChange(event.value)}
      onBlur={() => props.onCommit?.()}
      onSubmit={() => props.onSubmit?.()}
      class={`h-8 ${props.narrow ? "w-20" : "w-[200px]"} shrink-0 rounded-field border border-border bg-background px-3 text-body text-strong focus:border-selected-border ${props.disabled ? "opacity-50" : ""}`}
    />
  );
}
