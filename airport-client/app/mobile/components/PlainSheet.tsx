// showModalBottomSheet as the LAN screens open it: 18 top corners, no handle, the body inside the
// safe area and above the keyboard.
import { keyboardFrame, safeAreaInsets, Scroll, View, windowSize, type JSX } from "nsh";
import { Sheet } from "nsh/base";

export function PlainSheet(props: {
  open: boolean;
  label: string;
  onClose: () => void;
  /** The padding under the content, above the safe area. */
  bottom?: number;
  children: JSX.Element;
}) {
  const insets = safeAreaInsets();
  return (
    <Sheet
      open={props.open}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      accessibilityLabel={props.label}
      closeOnSwipe
      backdropClass="bg-barrier"
      popupClass="bg-mobile-popover"
      popupStyle={{
        borderTopLeftRadius: 18,
        borderTopRightRadius: 18,
        maxHeight: windowSize().height * 0.9,
        // The Flutter theme keeps sheets to a phone's width on iPad.
        width: "100%",
        maxWidth: 520,
        alignSelf: "center",
      }}
    >
      <Scroll style={{ flexShrink: 1 }}>
        <View
          style={{
            paddingHorizontal: 16,
            paddingTop: 16,
            paddingBottom: (props.bottom ?? 16) + Math.max(insets().bottom, keyboardFrame().height),
          }}
        >
          {props.children}
        </View>
      </Scroll>
    </Sheet>
  );
}
