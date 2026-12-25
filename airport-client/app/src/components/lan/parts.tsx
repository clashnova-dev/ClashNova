// The small pieces the LAN page shares: device glyphs, the presence dot and its icon buttons.
import { View } from "nsh";
import { Button as Press } from "nsh/base";
import type { LanDeviceType } from "../../../../src/lib/lan-transfer.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { tip } from "../../ui/tip.tsx";

const glyphs: Record<LanDeviceType, IconName> = {
  desktop: "monitor",
  laptop: "laptop",
  phone: "smartphone",
  tablet: "tablet",
  server: "server",
  tv: "tv",
  unknown: "help",
};
export const deviceIcon = (type: LanDeviceType | null): IconName => (type && glyphs[type]) || "help";

export function Dot(props: { on: boolean }) {
  return <View class={`size-1.5 shrink-0 rounded-full ${props.on ? "bg-success" : "bg-muted-foreground"}`} />;
}

/** A borderless icon button: 32pt, or 28pt in the device bar's header. */
export function IconAction(props: {
  icon: IconName;
  label: string;
  iconClass?: string;
  class?: string;
  /** Held down, as the add button is while its drawer is out. */
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  spinning?: boolean;
  /** Left without a hover hint, as the drawer's close button is. */
  plain?: boolean;
  onPress: () => void;
}) {
  const box = () =>
    `group shrink-0 items-center justify-center rounded-field disabled:opacity-45 ${
      props.active ? "bg-selected" : ""
    } ${props.danger ? "enabled:hover:bg-danger-bg" : "enabled:hover:bg-selected"} ${props.class ?? "size-8"}`;
  const tint = () =>
    `${props.iconClass ?? "size-4"} ${props.active ? "tint-accent-text" : "tint-muted-foreground"} ${
      props.danger ? "group-hover:tint-danger" : "group-hover:tint-accent-text"
    }`;
  return (
    <Press
      disabled={props.disabled}
      accessibilityLabel={props.label}
      tooltip={props.plain ? undefined : tip(props.label)}
      onPress={() => props.onPress()}
      class={box()}
    >
      <If when={props.spinning} else={<Icon name={props.icon} class={tint()} />}>
        <Spinner icon={props.icon} class={tint()} />
      </If>
    </Press>
  );
}
