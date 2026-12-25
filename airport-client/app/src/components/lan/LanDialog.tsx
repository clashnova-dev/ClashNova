// components/lan/LanDialog.vue: the shell of the LAN page dialogs — an icon badge with the title
// and an optional sender line, a body, and a right-aligned row of actions. They are open while
// mounted; as with the modal <dialog>, a press outside does not close them.
import { Text, View, type JSX } from "nsh";
import { Button as Press, Dialog } from "nsh/base";
import { t } from "../../i18n.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";

export function LanDialog(props: {
  title: string;
  icon: IconName;
  /** The card's width, where it is not the usual 400pt. */
  width?: string;
  /** Extra classes for the card. */
  class?: string;
  style?: { height?: number };
  /** Where the title stands beside the badge rather than at its top. */
  centered?: boolean;
  /** Who asks, named under the title. */
  from?: string;
  /** What follows the name there, such as the size of what is offered. */
  note?: string;
  /** Escape was pressed. */
  onClose: () => void;
  children: JSX.Element;
}) {
  return (
    <Dialog
      open
      animation="none"
      autoFocus={false}
      closeOnBackdropPress={false}
      accessibilityLabel={props.title}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      backdropClass="bg-overlay"
      class={`m-auto max-h-[90%] ${props.width ?? "w-[400px]"} rounded-card bg-background p-[22px] shadow-hover dark:shadow-hover-dark ${props.class ?? ""}`}
      style={props.style}
    >
      <View class={`flex-row gap-3 ${props.centered ? "items-center" : "items-start"}`}>
        <View class="h-8 w-10 shrink-0 items-center justify-center rounded-field bg-selected">
          <Icon name={props.icon} class="size-[22px] tint-accent-text" />
        </View>
        <View class="min-w-0 flex-1">
          <Text class="text-title font-semibold text-foreground" role="header">
            {props.title}
          </Text>
          <If when={props.from !== undefined}>
            <Text class="mt-[5px] text-caption text-muted-foreground">
              {t("lan.from")} <Text class="font-medium text-foreground">{props.from}</Text>
              {props.note ? ` · ${props.note}` : ""}
            </Text>
          </If>
        </View>
      </View>
      {props.children}
    </Dialog>
  );
}

/** A footer button of these dialogs; they do not change under the pointer. */
export function DialogButton(props: {
  label: string;
  icon?: IconName;
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Press
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onPress={() => props.onPress()}
      class={`h-8 flex-row items-center justify-center gap-1.5 rounded-field border px-3 disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-ring ${props.primary ? "border-transparent bg-primary" : "border-line bg-background"}`}
    >
      <If when={props.icon}>
        <Icon
          name={props.icon!}
          class={`size-[15px] ${props.primary ? "tint-primary-foreground" : "tint-foreground"}`}
        />
      </If>
      <Text class={`text-body ${props.primary ? "text-primary-foreground" : "text-foreground"}`}>{props.label}</Text>
    </Press>
  );
}

/** The bordered box of a single-line input, ringed while it has the focus. */
export const fieldBox =
  "h-8 flex-row items-center gap-2 rounded-field border border-border bg-background px-3 focus-within:border-selected-border focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-ring";
export const fieldInput =
  "h-full min-w-0 flex-1 bg-transparent p-0 text-body text-foreground placeholder:text-muted-foreground";
export const fieldLabel = "mb-[7px] mt-4 text-caption text-muted-foreground";
