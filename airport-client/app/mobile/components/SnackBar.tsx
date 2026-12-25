// Material's SnackBar as the Flutter pages show their short messages, gone after four seconds: fixed
// across the bottom of the page over the home indicator, or floating above it where a page asks.
import { createMotion, safeAreaInsets, signal, View } from "nsh";
import { Label } from "./Label.tsx";

const message = signal<{ text: string; id: number; floating: boolean } | null>(null);
let timer: number | undefined;
let shown = 0;

export function showSnackBar(text: string, options: { floating?: boolean } = {}) {
  clearTimeout(timer);
  message.set({ text, id: ++shown, floating: !!options.floating });
  timer = setTimeout(() => message.set(null), 4000);
}

function Bar(props: { text: string; floating: boolean }) {
  const insets = safeAreaInsets();
  const motion = createMotion({ enter: "slideInUp", duration: 250 });
  return (
    <View
      role="alert"
      class={`bg-inverse-surface ${props.floating ? "shadow-lg" : ""}`}
      style={{
        position: "absolute",
        // SnackBarBehavior.floating: 15 from the sides, 10 above the safe area, a 4 radius.
        left: props.floating ? 15 : 0,
        right: props.floating ? 15 : 0,
        bottom: props.floating ? 10 + insets().bottom : 0,
        borderRadius: props.floating ? 4 : 0,
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 14 + (props.floating ? 0 : insets().bottom),
        ...motion.style,
      }}
    >
      <Label class="text-inverse-foreground" text={props.text} />
    </View>
  );
}

/** Every page holds one, so the message stays on screen across a navigation. */
export function SnackBarHost() {
  return (
    <Each of={message() ? [message()!] : []} key={item => item.id}>
      {item => <Bar text={item().text} floating={item().floating} />}
    </Each>
  );
}
