// components/ui/ToggleSwitch.vue with the `.toggle-switch` rules of app.scss: a 44×26 track whose
// 18pt thumb travels 16pt. The rules view draws it at four fifths, as its CSS `scale(0.8)` does,
// while still taking the full 44pt of the row. The settings cards have their own 38×22 one.
import { View } from "nsh";
import { Switch } from "nsh/base";

export function ToggleSwitch(props: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  small?: boolean;
  compact?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const track = () =>
    props.compact
      ? "h-[22px] w-[38px] p-[3px]"
      : props.small
        ? "h-[20.8px] w-[35.2px] p-[2.4px]"
        : "h-[26px] w-[44px] p-[3px]";
  const thumb = () =>
    props.compact
      ? "size-[16px] checked:translate-x-[16px]"
      : props.small
        ? "size-[14.4px] checked:translate-x-[12.8px]"
        : "size-[18px] checked:translate-x-[16px]";
  return (
    <View class={`shrink-0 justify-center ${props.compact ? "h-[22px] w-[38px]" : "h-[26px] w-[44px]"}`}>
      <Switch
        checked={props.checked}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        onChange={event => props.onChange(event.checked)}
        class="disabled:opacity-50"
        trackClass={`rounded-card bg-switch-off checked:bg-primary transition-colors ${track()}`}
        thumbClass={`rounded-full bg-background checked:bg-primary-foreground shadow-popover dark:shadow-popover-dark transition-transform ${thumb()}`}
      />
    </View>
  );
}
