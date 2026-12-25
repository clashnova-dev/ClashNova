// The shared pieces of lib/widgets.dart and the theme's buttons, with the same measures.
import { View, type JSX } from "nsh";
import { tones, type Tone } from "../theme.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { Spinner } from "./Spinner.tsx";

export function Divider() {
  return <View class="bg-line" style={{ height: 1 }} />;
}

export function Gap(props: { height?: number; width?: number }) {
  return <View style={{ height: props.height, width: props.width }} />;
}

/** `CodeChip`: a square holding a two-character code or an icon. */
export function CodeChip(props: { code?: string; icon?: IconName }) {
  return (
    <View class="items-center justify-center rounded-lg bg-primary/10" style={{ width: 38, height: 38 }}>
      <If when={props.icon} else={<Label class="text-primary" text={props.code || "··"} size={12} weight="700" />}>
        <Icon name={props.icon!} size={18} class="tint-primary" />
      </If>
    </View>
  );
}

/** A tappable row of a menu list: icon, title, subtitle, chevron. */
export function MenuTile(props: {
  icon: IconName;
  title: string;
  subtitle?: string;
  trailing?: JSX.Element;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      onPress={() => props.onPress()}
      class="flex-row items-center active:bg-hover"
      style={{ minHeight: 56, paddingVertical: 10 }}
    >
      <Icon name={props.icon} size={22} class="tint-strong" />
      <Gap width={16} />
      <View class="flex-1">
        <Label class="text-foreground" text={props.title} size={15} weight="600" />
        <If when={props.subtitle}>
          <Gap height={2} />
          <Label class="truncate text-muted-foreground" text={props.subtitle!} size={12} />
        </If>
      </View>
      {props.trailing}
      <Gap width={4} />
      <Icon name="chevronRight" size={20} class="tint-muted-foreground" />
    </View>
  );
}

export function Pill(props: { label: string; tone?: Tone }) {
  const tone = () => tones[props.tone ?? "muted"];
  return (
    <View class={`rounded-full ${tone().bg}`} style={{ paddingHorizontal: 10, paddingVertical: 4 }}>
      <Label class={tone().text} text={props.label} size={12} weight="600" />
    </View>
  );
}

/** The theme's FilledButton: 48 high, the label 15 bold in the button's own line height. Disabled
 * it takes Material's faint fill, as the theme leaves that to the default. */
export function FilledButton(props: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** A spinner in the icon's place. */
  busy?: boolean;
  /** The home connect button is a pill; the others use the small radius. */
  pill?: boolean;
  icon?: IconName;
  iconSize?: number;
}) {
  const leading = () => props.busy || !!props.icon;
  return (
    <View
      role="button"
      accessibilityState={{ disabled: !!props.disabled }}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      class={`flex-row items-center justify-center ${props.disabled ? "bg-foreground/12" : "bg-primary active:opacity-90"} ${props.pill ? "rounded-full" : "rounded-lg"}`}
      // Material insets a button with an icon 16 at the start and 24 at the end.
      style={{ minHeight: 48, paddingLeft: leading() ? 16 : 24, paddingRight: 24 }}
    >
      <If when={props.busy}>
        <Spinner size={14} class="tint-muted-foreground" />
        <Gap width={8} />
      </If>
      <If when={!props.busy && props.icon}>
        <Icon
          name={props.icon!}
          size={props.iconSize ?? 18}
          class={props.disabled ? "tint-muted-foreground" : "tint-primary-foreground"}
        />
        <Gap width={8} />
      </If>
      <Label
        class={props.disabled ? "text-foreground/38" : "text-primary-foreground"}
        text={props.label}
        size={15}
        weight="600"
        spacing={0}
        height={null}
      />
    </View>
  );
}

/** The theme's OutlinedButton: 48 high, a hairline border. */
export function OutlinedButton(props: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  iconSize?: number;
  /** The chain page's button is cobalt where the theme's is not. */
  tone?: "brand";
  height?: number;
  disabled?: boolean;
}) {
  return (
    <View
      role="button"
      accessibilityState={{ disabled: !!props.disabled }}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      class={`flex-row items-center justify-center rounded-lg border ${props.disabled ? "border-foreground/12" : "border-border active:bg-hover"}`}
      style={{ height: props.height ?? 48, paddingLeft: props.icon ? 16 : 24, paddingRight: 24 }}
    >
      <If when={props.icon}>
        <Icon name={props.icon!} size={props.iconSize ?? 18} class={props.tone ? "tint-primary" : "tint-strong"} />
        <Gap width={8} />
      </If>
      <Label
        class={props.disabled ? "text-foreground/38" : props.tone ? "text-primary" : "text-strong"}
        text={props.label}
        size={14}
        weight="500"
        spacing={0.1}
        height={null}
      />
    </View>
  );
}

/** A card: `Panel` of lib/widgets.dart, highlighted while selected. */
export function Panel(props: { selected?: boolean; onPress?: () => void; children: JSX.Element }) {
  return (
    <View
      // Not one element to screen readers: the card's own buttons stay reachable.
      accessible={false}
      onPress={() => props.onPress?.()}
      class={props.selected ? "border-primary bg-primary/8" : "bg-card"}
      style={{ padding: 16, borderRadius: 12, borderWidth: props.selected ? 1.5 : 0 }}
    >
      {props.children}
    </View>
  );
}

/** The centered hint of an empty list page. */
export function EmptyState(props: {
  title: string;
  hint: string;
  action?: JSX.Element;
  /** Sits where it is put instead of filling the space and centering in it. */
  inline?: boolean;
}) {
  return (
    <View class={props.inline ? "items-center" : "flex-1 items-center justify-center"} style={{ padding: 28 }}>
      <Label class="text-foreground" text={props.title} size={16} weight="600" />
      <Gap height={8} />
      <Label class="text-muted-foreground" text={props.hint} size={13} style={{ textAlign: "center" }} />
      <If when={props.action}>
        <Gap height={16} />
        {props.action}
      </If>
    </View>
  );
}
