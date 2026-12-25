// Material 3's AlertDialog: 280 wide, buttons at the end. The settings dialog gives it an 8 radius and
// a 17 point title; with `standard` it keeps Material's own 28 radius and 24 point headline.
import { safeAreaInsets, View, windowSize, type JSX } from "nsh";
import { Dialog } from "nsh/base";
import { Label } from "./Label.tsx";
import { FilledButton } from "./ui.tsx";

export function AlertDialog(props: {
  open: boolean;
  title: string;
  onClose: () => void;
  actions: { label: string; onPress: () => void; filled?: boolean }[];
  /** Wider content than the 280 an AlertDialog starts at. */
  width?: number;
  /** False keeps it open on a tap outside: only its buttons answer. */
  dismissible?: boolean;
  standard?: boolean;
  /** Material's own dialog surface, for a dialog that names no background color. */
  tinted?: boolean;
  children: JSX.Element;
}) {
  const insets = safeAreaInsets();
  return (
    <Dialog
      open={props.open}
      animation="fade"
      onOpenChange={event => {
        if (!event.open && props.dismissible !== false) props.onClose();
      }}
      accessibilityLabel={props.title}
      backdropClass="bg-barrier"
      class={`m-auto ${props.tinted ? "bg-dialog" : "bg-mobile-popover"}`}
      style={{
        // Material's dialog is as wide as its content asks, from 280 up to 40 from the sides.
        ...(props.standard && !props.width
          ? { minWidth: 280, maxWidth: windowSize().width - 80 }
          : { width: Math.min(props.width ?? 280, windowSize().width - 80) }),
        borderRadius: props.standard ? 28 : 8,
        padding: 24,
        paddingBottom: 0,
        // Flutter centers it between the safe area's edges.
        top: (insets().top - insets().bottom) / 2,
      }}
    >
      <Label
        class={props.standard ? "text-on-surface" : "text-foreground"}
        text={props.title}
        size={props.standard ? 24 : 17}
        height={1.333}
        spacing={0}
      />
      <View style={{ paddingTop: 16, paddingBottom: 24 }}>{props.children}</View>
      <View class="flex-row items-center justify-end" style={{ gap: 8, height: 48, marginBottom: 24 }}>
        <Each of={props.actions}>
          {action => (
            <If when={action().filled} else={<TextButton label={action().label} onPress={action().onPress} />}>
              <FilledButton label={action().label} onPress={action().onPress} />
            </If>
          )}
        </Each>
      </View>
    </Dialog>
  );
}

export function TextButton(props: { label: string; onPress: () => void }) {
  return (
    <View
      role="button"
      onPress={() => props.onPress()}
      class="items-center justify-center rounded-full active:bg-hover"
      style={{ minWidth: 64, height: 40, paddingHorizontal: 12 }}
    >
      <Label class="text-primary" text={props.label} size={14} weight="500" spacing={0.1} />
    </View>
  );
}
