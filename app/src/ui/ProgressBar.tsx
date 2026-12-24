// components/ui/ProgressBar.vue. `value` is a percentage.
import { View } from "nsh";

export function ProgressBar(props: { value: number; label: string }) {
  const percent = () => (Number.isFinite(props.value) ? Math.max(0, Math.min(100, props.value)) : 0);
  return (
    <View
      role="progressbar"
      accessibilityLabel={props.label}
      accessibilityValue={{ min: 0, max: 100, now: percent() }}
      class="h-1.5 overflow-hidden rounded-full bg-seg-bg"
    >
      <View class="h-full bg-primary" style={{ width: `${percent()}%` }} />
    </View>
  );
}
