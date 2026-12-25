// A screen with the Flutter app's app bar: 56 high, the title at the start, no hairline. The system
// header stays hidden so the bar looks the same as before; the stack keeps the native push and the
// swipe back.
import { safeAreaInsets, View, type JSX } from "nsh";
import { NavPage } from "nsh/base";
import { nav } from "../nav.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { SnackBarHost } from "./SnackBar.tsx";

export function IconButton(props: {
  icon: IconName;
  label: string;
  onPress: () => void;
  tint?: string;
  size?: number;
  disabled?: boolean;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      class={`items-center justify-center rounded-full active:bg-hover ${props.disabled ? "opacity-38" : ""}`}
      style={{ width: 48, height: 48 }}
    >
      <Icon name={props.icon} size={props.size} class={props.tint ?? "tint-foreground"} />
    </View>
  );
}

/** The app bar's text action: at least 64 wide, 40 high inside a 48 touch target. */
export function TextButton(props: { label: string; tint?: string; disabled?: boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityState={{ disabled: !!props.disabled }}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      class="items-center justify-center"
      style={{ height: 48 }}
    >
      <View
        class="items-center justify-center rounded-full active:bg-hover"
        style={{ minWidth: 64, height: 40, paddingHorizontal: 12 }}
      >
        <Label
          class={props.disabled ? "text-foreground/38" : (props.tint ?? "text-primary")}
          text={props.label}
          weight="500"
          spacing={0.1}
          height={null}
        />
      </View>
    </View>
  );
}

function AppBar(props: { title: string; back?: boolean; actions?: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <View class="bg-background" style={{ paddingTop: insets().top }}>
      <View class="flex-row items-center" style={{ height: 56 }}>
        <If when={props.back} else={<View style={{ width: 16 }} />}>
          <View
            role="button"
            accessibilityLabel="Back"
            onPress={() => nav.pop()}
            class="items-center justify-center active:opacity-60"
            style={{ width: 56, height: 56, marginRight: 16 }}
          >
            <Icon name="back" class="tint-foreground" />
          </View>
        </If>
        <Label
          class="flex-1 truncate text-foreground"
          text={props.title}
          size={18}
          weight="700"
          spacing={-0.1}
          height={null}
        />
        {props.actions}
      </View>
    </View>
  );
}

export function Page(props: { title: string; back?: boolean; actions?: JSX.Element; children: JSX.Element }) {
  return (
    <NavPage title={props.title} headerVisible={false}>
      <View class="flex-1 bg-background">
        <AppBar title={props.title} back={props.back} actions={props.actions} />
        {props.children}
        <SnackBarHost />
      </View>
    </NavPage>
  );
}
