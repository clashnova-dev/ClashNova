// Material 3's ListTile as the LAN screens use it: 16 from the start and 24 from the end, a 24 wide
// leading icon with 16 to the titles; 72 high with a subtitle and 56 without.
import { View, type JSX } from "nsh";
import { Label } from "./Label.tsx";

export function ListTile(props: {
  leading?: JSX.Element;
  title: string;
  subtitle?: JSX.Element;
  trailing?: JSX.Element;
  onPress?: () => void;
  /** `contentPadding: EdgeInsets.zero`. */
  flush?: boolean;
  disabled?: boolean;
}) {
  return (
    <View
      role={props.onPress ? "button" : undefined}
      accessible={props.onPress ? undefined : false}
      onPress={props.onPress ? () => props.onPress!() : undefined}
      class={`flex-row items-center ${props.onPress ? "active:bg-hover" : ""}`}
      style={{
        minHeight: props.subtitle ? 72 : 56,
        paddingLeft: props.flush ? 0 : 16,
        paddingRight: props.flush ? 0 : 24,
        paddingVertical: 4,
      }}
    >
      <If when={props.leading}>
        <View style={{ width: 24, marginRight: 16 }}>{props.leading}</View>
      </If>
      <View class="flex-1">
        <Label
          class={`truncate ${props.disabled ? "text-foreground/38" : "text-foreground"}`}
          text={props.title}
          size={16}
          height={1.5}
          spacing={0.5}
        />
        {props.subtitle}
      </View>
      <If when={props.trailing}>
        <View style={{ marginLeft: 16 }}>{props.trailing}</View>
      </If>
    </View>
  );
}
