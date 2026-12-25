// A labelled single-line field, matching components/ui/BaseInput.vue.
import { Text, View } from "nsh";
import { Input } from "nsh/base";

export function TextField(props: {
  label: string;
  value: string;
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  keyboardType?: "default" | "url" | "numeric";
  onChange: (value: string) => void;
  onSubmit?: () => void;
}) {
  return (
    <View class="gap-2" disabled={props.disabled}>
      <Text class="text-body font-[550] text-foreground">{props.label}</Text>
      <Input
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        readonly={props.disabled}
        autoFocus={props.autoFocus}
        autoCorrect={false}
        autoCapitalize="none"
        maxLength={props.maxLength}
        keyboardType={props.keyboardType ?? "default"}
        submitBehavior="submit"
        onSubmit={() => props.onSubmit?.()}
        onChange={event => props.onChange(event.value)}
        class={`h-8 px-3 rounded-field border border-border bg-background text-body text-foreground focus:border-selected-border placeholder:text-muted-foreground ${props.disabled ? "opacity-50" : ""}`}
      />
    </View>
  );
}
