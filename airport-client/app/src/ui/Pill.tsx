// The `.pill` of the stylesheet: a short figure or state on a tinted capsule.
import { Text, View } from "nsh";
import type { Tone } from "../../../src/types/ui.ts";

export const pillColors: Record<Tone, { box: string; text: string; ring: string }> = {
  idle: { box: "bg-pill-bg", text: "text-pill-text", ring: "hover:border-pill-text" },
  good: { box: "bg-success-bg", text: "text-success", ring: "hover:border-success" },
  fair: { box: "bg-warn-bg", text: "text-warn", ring: "hover:border-warn" },
  bad: { box: "bg-danger-bg", text: "text-danger", ring: "hover:border-danger" },
};

export function Pill(props: { tone: Tone; label: string }) {
  return (
    <View class={`shrink-0 rounded-full px-[9px] py-0.5 ${pillColors[props.tone].box}`}>
      <Text class={`text-body font-semibold leading-[18px] tabular-nums ${pillColors[props.tone].text}`}>
        {props.label}
      </Text>
    </View>
  );
}
