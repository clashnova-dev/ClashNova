// A turning arc, as Flutter's CircularProgressIndicator shows at these sizes.
import { createMotion, Image, View } from "nsh";
import progress from "../icons/progress.svg";

export function Spinner(props: { size: number; class?: string }) {
  const spin = createMotion({ enter: "spin" });
  return (
    <View style={spin.style}>
      <Image src={progress} class={props.class ?? "tint-primary"} style={{ width: props.size, height: props.size }} />
    </View>
  );
}
