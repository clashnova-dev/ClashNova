// lib/widgets.dart's AppSelect: a bordered trigger opening a bottom sheet of options.
import { signal, View } from "nsh";
import { Icon, type IconName } from "./Icon.tsx";
import { Label } from "./Label.tsx";
import { OptionSheet, PickerOption } from "./OptionSheet.tsx";
import { Gap } from "./ui.tsx";

export function Select<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  icon?: IconName;
  sheetTitle?: string;
  height?: number;
}) {
  const open = signal(false);
  const current = () => props.options.find(option => option.value === props.value) ?? props.options[0]!;
  return (
    <View>
      <View
        role="button"
        accessibilityLabel={current().label}
        onPress={() => open.set(true)}
        class="flex-row items-center rounded-lg border border-border bg-mobile-popover active:bg-hover"
        style={{ height: props.height ?? 40, paddingHorizontal: 12 }}
      >
        <If when={props.icon}>
          <Icon name={props.icon!} size={18} class="tint-muted-foreground" />
          <Gap width={8} />
        </If>
        <View class="flex-1">
          <Label class="truncate text-strong" text={current().label} weight="600" />
        </View>
        <Icon name="chevronDown" size={18} class="tint-muted-foreground" />
      </View>
      <OptionSheet
        open={open()}
        title={props.sheetTitle}
        label={current().label}
        radius={12}
        onClose={() => open.set(false)}
      >
        <Each of={props.options}>
          {option => (
            <PickerOption
              label={option().label}
              selected={option().value === props.value}
              onPress={() => {
                props.onChange(option().value);
                open.set(false);
              }}
            />
          )}
        </Each>
      </OptionSheet>
    </View>
  );
}
