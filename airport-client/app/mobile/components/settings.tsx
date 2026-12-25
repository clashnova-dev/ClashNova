// The grouped rows of lib/pages/settings_page.dart (_Group, _GroupBody, _Row).
import { safeAreaInsets, Scroll, View, type JSX } from "nsh";
import { Icon, type IconName } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { Divider, Gap } from "./ui.tsx";

/** pageScrollPadding(context, top: 8, bottom: 28). */
export function SettingsList(props: { children: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <Scroll class="flex-1">
      <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 + insets().bottom }}>{props.children}</View>
    </Scroll>
  );
}

export function GroupLabel(props: { text: string }) {
  return (
    <View style={{ paddingLeft: 6, paddingBottom: 8 }}>
      <Label class="text-muted-foreground" text={props.text} size={13} weight="600" />
    </View>
  );
}

/** A hairline that starts where the row titles do; it goes above every row but the first. */
export function RowDivider() {
  return (
    <View style={{ paddingLeft: 52 }}>
      <Divider />
    </View>
  );
}

export function SettingsRow(props: {
  icon: IconName;
  /** The brand marks take the accent color. */
  iconTint?: string;
  title: string;
  value?: string;
  trailing?: JSX.Element;
  onPress?: () => void;
}) {
  return (
    <View
      role={props.onPress ? "button" : undefined}
      onPress={props.onPress ? () => props.onPress!() : undefined}
      class={`flex-row items-center ${props.onPress ? "active:bg-hover" : ""}`}
      style={{ padding: 14 }}
    >
      <View class="items-center justify-center" style={{ width: 20, height: 20 }}>
        <Icon name={props.icon} size={20} class={props.iconTint ?? "tint-strong"} />
      </View>
      <Gap width={14} />
      <View class="flex-1">
        <Label class="truncate text-foreground" text={props.title} size={15} />
      </View>
      <If when={props.trailing}>
        <Gap width={12} />
        {props.trailing}
      </If>
      <If when={!props.trailing && props.value}>
        <Gap width={12} />
        <View style={{ maxWidth: "46%" }}>
          <Label class="truncate text-muted-foreground" text={props.value!} size={14} style={{ textAlign: "right" }} />
        </View>
      </If>
      <If when={props.onPress}>
        <Gap width={4} />
        <Icon name="chevronRight" size={20} class="tint-muted-foreground" />
      </If>
    </View>
  );
}
