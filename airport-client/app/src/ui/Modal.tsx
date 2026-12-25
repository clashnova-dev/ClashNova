// The `<dialog class="subscription-dialog">` of the Vue shell: a 480pt card over a dimmed window,
// closed by Escape or a press outside unless it is busy.
import { Text, View, windowSize, type JSX } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "../i18n.ts";
import { Button } from "./Button.tsx";

export function Modal(props: {
  open: boolean;
  title: string;
  busy?: boolean;
  /** Opens with its first field focused. As in the Vue shell (lib/dialog-focus.ts), a dialog
   * otherwise takes the focus as a whole, so that no control comes up ringed. */
  autoFocus?: boolean;
  onClose: () => void;
  /** The card's width class, where it is not the usual 480pt. */
  width?: string;
  /** The fixed sizes of BaseDialog.vue, whose body scrolls: 680×560 or 880×620, less on a small
   * window. */
  size?: "md" | "lg";
  /** A full height panel at the right edge; `expanded` makes it nearly fill the window. */
  drawer?: boolean;
  expanded?: boolean;
  /** What screen readers call the close button, where "Close" does not say enough. */
  closeLabel?: string;
  /** Stands beside the close button, such as a link to another view. */
  head?: JSX.Element;
  /** Extra classes for the card. */
  class?: string;
  children: JSX.Element;
}) {
  const sized = () => {
    const window = windowSize();
    if (props.expanded) return { width: window.width - 32, height: window.height - 32, maxHeight: window.height - 32 };
    if (props.drawer)
      return { width: Math.min(560, window.width - 56), height: window.height, maxHeight: window.height };
    if (!props.size) return undefined;
    const [width, height] = props.size === "lg" ? [880, 620] : [680, 560];
    return {
      width: Math.min(width, window.width - 40),
      height: Math.min(height, window.height - 64),
      maxHeight: window.height - 48,
    };
  };
  return (
    <Dialog
      open={props.open}
      animation="none"
      autoFocus={!!props.autoFocus}
      closeOnEscape={!props.busy}
      closeOnBackdropPress={!props.busy}
      accessibilityLabel={props.title}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      backdropClass="bg-overlay"
      class={`${props.drawer && !props.expanded ? "ml-auto rounded-l-card" : "m-auto rounded-card"} ${props.size || props.drawer ? "" : `max-h-[90%] ${props.width ?? "w-[480px]"}`} bg-background p-7 shadow-popover dark:shadow-popover-dark ${props.class ?? ""}`}
      style={sized()}
    >
      <View class="flex-row items-center justify-between gap-4">
        <Text class="text-metric font-[650] text-foreground" role="header">
          {props.title}
        </Text>
        <View class="flex-row items-center gap-2.5">
          {props.head}
          <Button
            variant="close"
            icon="close"
            iconClass="size-5"
            disabled={props.busy}
            accessibilityLabel={props.closeLabel ?? t("common.close")}
            onPress={props.onClose}
          />
        </View>
      </View>
      {props.children}
    </Dialog>
  );
}
