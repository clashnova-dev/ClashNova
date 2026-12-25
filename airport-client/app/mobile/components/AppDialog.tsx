// lib/widgets.dart's AppDialog: a title with a close button, an optional subtitle, the body and a
// row of equal width actions.
import { keyboardFrame, safeAreaInsets, Scroll, View, windowSize, type JSX } from "nsh";
import { Dialog } from "nsh/base";
import { Icon } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { Gap } from "./ui.tsx";

export function AppDialog(props: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  actions: JSX.Element;
  children: JSX.Element;
  /** Lets a tall body scroll between the header and the actions. */
  scrollable?: boolean;
}) {
  const insets = safeAreaInsets();
  // Flutter keeps a dialog 24 from the edges of the free screen.
  const room = () => windowSize().height - insets().top - Math.max(insets().bottom, keyboardFrame().height) - 48;
  return (
    <Dialog
      open={props.open}
      animation="fade"
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      accessibilityLabel={props.title}
      backdropClass="bg-barrier"
      class="m-auto bg-mobile-popover"
      style={{
        width: Math.min(420, Math.max(280, windowSize().width - 56)),
        borderRadius: 12,
        paddingHorizontal: 20,
        paddingTop: 18,
        paddingBottom: 16,
        // Flutter centers it between the status bar and the home indicator or the keyboard.
        top: (insets().top - Math.max(insets().bottom, keyboardFrame().height)) / 2,
        ...(props.scrollable ? { maxHeight: room() } : {}),
      }}
    >
      <View class="flex-row items-center" style={{ height: 44 }}>
        <Label class="flex-1 text-foreground" text={props.title} size={18} weight="700" />
        <View
          role="button"
          accessibilityLabel="Close"
          onPress={() => props.onClose()}
          class="items-center justify-center rounded-lg active:bg-hover"
          style={{ width: 44, height: 44 }}
        >
          <Icon name="x" size={20} class="tint-muted-foreground" />
        </View>
      </View>
      <If when={props.subtitle}>
        <Gap height={6} />
        <Label class="text-muted-foreground" text={props.subtitle!} size={13} height={1.4} />
      </If>
      <Gap height={18} />
      <If when={props.scrollable} else={props.children}>
        <Scroll style={{ flexShrink: 1 }}>{props.children}</Scroll>
      </If>
      <Gap height={22} />
      <View class="flex-row" style={{ gap: 12 }}>
        {props.actions}
      </View>
    </Dialog>
  );
}
