// An icon turning while something is in flight (`.spin` in the Vue shell).
import { createMotion, View } from "nsh";
import { Icon, type IconName } from "./Icon.tsx";

export function Spinner(props: { icon?: IconName; class: string }) {
  const motion = createMotion({ enter: "spin" });
  return (
    <View style={motion.style}>
      <Icon name={props.icon ?? "loader"} class={props.class} />
    </View>
  );
}
