// components/ui/SegmentedControl.vue, and the `.seg` rows of the settings cards (app.scss), which
// are a little taller, may carry icons and fit the card's width.
import { Text, View, windowSize, type KeyEvent, type ViewRef } from "nsh";
import { Button as Press } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";

type Option = { value: string; label: string; icon?: IconName };

export function SegmentedControl(props: {
  value: string;
  label: string;
  options: Option[];
  disabled?: boolean;
  setting?: boolean;
  /** Across the whole row, the choices sharing it evenly (the security card). */
  full?: boolean;
  onChange: (value: string) => void;
}) {
  // A narrow window drops the icons and some of the padding (the stylesheet's `max-width: 900px`).
  const narrow = () => windowSize().width <= 900;
  const buttons = new Map<string, ViewRef>();
  // Arrows, Home and End choose as a radio group does, and take the focus along.
  function navigate(event: KeyEvent, value: string) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || props.disabled) return;
    const values = props.options.map(option => option.value);
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? values.length - 1
          : (values.indexOf(value) + step + values.length) % values.length;
    props.onChange(values[next]!);
    buttons.get(values[next]!)?.focus();
  }
  return (
    <View
      role="group"
      accessibilityLabel={props.label}
      class={`max-w-full flex-row items-stretch gap-0.5 rounded-field bg-seg-bg p-[3px] ${props.full ? "self-stretch" : ""}`}
    >
      <Each of={props.options} key={(option: Option) => option.value}>
        {option => {
          const on = () => props.value === option().value;
          const box = () =>
            props.full
              ? "min-h-[30px] flex-1 px-3 py-1"
              : props.setting
                ? `min-h-[28px] gap-1.5 py-[3px] ${narrow() ? "px-2" : "px-2.5"}`
                : "min-h-[26px] gap-2 px-2.5";
          const active = () =>
            props.setting
              ? "bg-seg-active shadow-popover dark:shadow-popover-dark"
              : "bg-seg-active shadow-control dark:shadow-control-dark";
          const ink = () =>
            on() ? "font-semibold text-foreground" : props.setting ? "text-pill-text" : "text-muted-foreground";
          return (
            // The keys are taken by a view around the button: a button reports none itself.
            <View
              class={props.full ? "flex-1 flex-row" : "flex-row"}
              captureKeys={["left", "right", "home", "end"]}
              onKeyDown={event => navigate(event, option().value)}
            >
              <Press
                disabled={props.disabled}
                accessibilityLabel={option().label}
                accessibilityState={{ pressed: on() }}
                onPress={() => props.onChange(option().value)}
                ref={(node: ViewRef) => buttons.set(option().value, node)}
                class={`flex-row items-center justify-center rounded-control disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring ${box()} ${on() ? active() : "enabled:hover:bg-hover"}`}
              >
                <If when={option().icon && !narrow()}>
                  <Icon
                    name={option().icon!}
                    class={`${props.setting ? "size-[14px]" : "size-4"} ${on() ? "tint-foreground" : "tint-pill-text"}`}
                  />
                </If>
                <Text class={`text-body whitespace-nowrap ${ink()}`}>{option().label}</Text>
              </Press>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
