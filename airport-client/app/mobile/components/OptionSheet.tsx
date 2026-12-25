// The settings page's bottom sheet (_showOptionSheet) and its rows.
import { safeAreaInsets, Scroll, View, windowSize, type JSX } from "nsh";
import { Sheet } from "nsh/base";
import { Icon } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { Gap } from "./ui.tsx";

export function OptionSheet(props: {
  open: boolean;
  title?: string;
  /** What screen readers call the sheet when it shows no title. */
  label?: string;
  /** The top corners: 20 on the settings sheets, 12 on a select's. */
  radius?: number;
  /** The padding under the rows, above the home indicator. */
  bottom?: number;
  onClose: () => void;
  children: JSX.Element;
}) {
  const insets = safeAreaInsets();
  return (
    <Sheet
      open={props.open}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      accessibilityLabel={props.title ?? props.label}
      closeOnSwipe
      backdropClass="bg-barrier"
      popupClass="bg-mobile-popover"
      popupStyle={{
        borderTopLeftRadius: props.radius ?? 20,
        borderTopRightRadius: props.radius ?? 20,
        maxHeight: windowSize().height * 0.9,
        // The Flutter theme keeps sheets to a phone's width on iPad.
        width: "100%",
        maxWidth: 520,
        alignSelf: "center",
      }}
    >
      <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: (props.bottom ?? 16) + insets().bottom }}>
        <View class="self-center bg-line" style={{ width: 36, height: 4, borderRadius: 2, marginBottom: 10 }} />
        <If when={props.title}>
          <View style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 8 }}>
            <Label class="text-foreground" text={props.title!} size={17} weight="700" />
          </View>
        </If>
        <Scroll style={{ flexShrink: 1 }}>{props.children}</Scroll>
      </View>
    </Sheet>
  );
}

export function PickerOption(props: { label: string; desc?: string; selected: boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityState={{ selected: props.selected }}
      onPress={() => props.onPress()}
      class="flex-row items-center rounded-lg active:bg-hover"
      style={{ paddingHorizontal: 12, paddingVertical: 14 }}
    >
      <View class="flex-1">
        <Label
          class={props.selected ? "text-primary" : "text-foreground"}
          text={props.label}
          size={15}
          weight={props.selected ? "600" : "500"}
        />
        <If when={props.desc}>
          <Gap height={2} />
          <Label class="text-muted-foreground" text={props.desc!} size={12} />
        </If>
      </View>
      <If when={props.selected}>
        <Icon name="circleCheck" size={20} class="tint-primary" />
      </If>
    </View>
  );
}
