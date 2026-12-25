// The app-drawn select of components/ui/SelectMenu.vue: a bordered trigger and a list whose chosen
// row carries a check mark.
import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";

export function SelectMenu(props: {
  value: string;
  /** `meta` is a muted figure after the label, such as a latency. */
  options: { value: string; label: string; meta?: string }[];
  label: string;
  /** A glyph ahead of the chosen value. */
  icon?: IconName;
  disabled?: boolean;
  /** Caption-sized text, as the rules toolbar's source filter has. */
  small?: boolean;
  /** Extra classes for the trigger, such as a wider minimum. */
  class?: string;
  onChange: (value: string) => void;
}) {
  const current = () => props.options.find(option => option.value === props.value)?.label ?? "";
  return (
    <Select
      items={props.options.map(option => ({ value: option.value, title: option.label }))}
      value={props.value}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      cover={false}
      align="end"
      offset={6}
      onChange={event => event.value !== null && props.onChange(event.value)}
      popupClass="max-h-60 rounded-card border border-line bg-background p-[5px] shadow-popover dark:shadow-popover-dark"
      itemClass="group rounded-field hover:bg-hover focus:bg-hover selected:font-semibold selected:text-accent-text"
      renderItem={item => (
        <View class="min-h-[34px] flex-row items-center justify-between gap-3.5 px-2.5 py-1.5">
          <Text class="flex-1 truncate text-body">{item.title}</Text>
          <Text class="text-body tabular-nums text-muted-foreground">
            {props.options.find(option => option.value === item.value)?.meta ?? ""}
          </Text>
          <Icon name="check" class="size-[15px] tint-accent-text opacity-0 group-selected:opacity-100" />
        </View>
      )}
      trigger={
        <View
          class={`group h-8 ${props.class?.includes("min-w-") ? "" : "min-w-[150px]"} flex-row items-center gap-2 rounded-field border border-border bg-background pl-3 pr-2.5 transition-colors hover:border-selected-border aria-expanded:border-selected-border ${props.disabled ? "opacity-50" : ""} ${props.class ?? ""}`}
        >
          <If when={props.icon}>
            <Icon name={props.icon!} class="size-[15px] tint-muted-foreground" />
          </If>
          <Text class={`flex-1 truncate text-strong ${props.small ? "text-caption" : "text-body"}`}>{current()}</Text>
          <Icon
            name="chevronDown"
            class="size-[15px] tint-muted-foreground transition-transform group-aria-expanded:rotate-180"
          />
        </View>
      }
    />
  );
}
