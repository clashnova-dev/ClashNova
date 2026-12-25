// Material 3's switch (52x32), scaled into the 28 high box the settings rows give it unless `full`.
import { View } from "nsh";

export function Switch(props: {
  value: boolean;
  label: string;
  onChange: (value: boolean) => void;
  /** Flutter's own size: 60x48 with its padding. */
  full?: boolean;
  disabled?: boolean;
}) {
  const scale = props.full ? 1 : 28 / 48;
  const border = () => (props.value ? 0 : 2 * scale);
  const thumb = () => (props.value ? 24 : 16) * scale;
  return (
    <View
      role="switch"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.value, disabled: !!props.disabled }}
      onPress={() => {
        if (!props.disabled) props.onChange(!props.value);
      }}
      class={`items-center justify-center ${props.disabled ? "opacity-40" : ""}`}
      style={{ width: 60 * scale, height: props.full ? 48 : 28 }}
    >
      <View
        class={`transition-colors ${props.value ? "bg-primary" : "border-outline bg-switch-track"}`}
        style={{ width: 52 * scale, height: 32 * scale, borderRadius: 16 * scale, borderWidth: border() }}
      >
        <View
          class={`absolute rounded-full ${props.value ? "bg-primary-foreground" : "bg-outline"}`}
          style={{
            width: thumb(),
            height: thumb(),
            top: 16 * scale - thumb() / 2 - border(),
            left: (props.value ? 36 : 16) * scale - thumb() / 2 - border(),
          }}
        />
      </View>
    </View>
  );
}
