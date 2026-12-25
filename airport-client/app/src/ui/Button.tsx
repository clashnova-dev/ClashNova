// The app's buttons, matching src/styles/app.scss and components/ui/BaseButton.vue. Labels inherit
// the button's text color; icons follow it through `group-*` tints.
import { Text } from "nsh";
import { Button as Press } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";
import { tip } from "./tip.tsx";

type Variant = "default" | "primary" | "danger" | "link" | "icon" | "close";

// Hover looks apply to enabled buttons only, as in the stylesheet's `:hover:not(:disabled)`.
const boxes: Record<Variant, string> = {
  default:
    "h-8 px-3 border border-border bg-background text-strong enabled:hover:bg-hover enabled:hover:border-selected-border enabled:hover:text-accent-text",
  primary:
    "h-8 px-3 border border-accent-text bg-primary text-primary-foreground font-semibold enabled:hover:bg-primary-hover",
  // The confirmation dialog's filled button, its only use.
  danger: "h-8 px-3 border border-danger bg-danger text-background enabled:hover:brightness-[0.94]",
  link: "min-h-7 gap-[5px] py-1 text-accent-text enabled:hover:underline",
  icon: "border border-border bg-background text-strong enabled:hover:bg-hover enabled:hover:border-selected-border enabled:hover:text-accent-text",
  close: "size-8 text-strong enabled:hover:bg-hover",
};

const tints: Record<Variant, string> = {
  default: "tint-strong group-hover:tint-accent-text",
  primary: "tint-primary-foreground",
  danger: "tint-background",
  link: "tint-accent-text",
  icon: "tint-strong group-hover:tint-accent-text",
  close: "tint-strong group-hover:tint-accent-text",
};

export function Button(props: {
  variant?: Variant;
  label?: string;
  icon?: IconName;
  iconClass?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  /** A 12px label, for the rows of small buttons. */
  small?: boolean;
  /** The 36px icon button of the subscription cards; the others are 32px. */
  large?: boolean;
  /** Extra classes for the box: width, flex, the remove button's danger hover. */
  class?: string;
  /** Shown on hover, as the `title` of the Vue buttons. */
  hint?: string;
  onPress: () => void;
}) {
  const variant = () => props.variant ?? "default";
  const square = () => (variant() === "icon" ? (props.large ? "size-9" : "size-8") : "");
  return (
    <Press
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      tooltip={tip(props.hint)}
      onPress={() => props.onPress()}
      class={`group flex-row items-center justify-center gap-2 rounded-field ${props.small ? "text-caption" : "text-body"} transition-colors disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-ring ${boxes[variant()]} ${square()} ${props.class ?? ""}`}
    >
      <If when={props.icon}>
        <Icon name={props.icon!} class={`${tints[variant()]} ${props.iconClass ?? "size-4"}`} />
      </If>
      <If when={props.label}>
        <Text class="truncate">{props.label}</Text>
      </If>
    </Press>
  );
}
