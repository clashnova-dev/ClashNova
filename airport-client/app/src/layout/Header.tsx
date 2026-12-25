// layout/header/index.vue: the page title, the connection status pill and, off macOS, the window's
// own buttons.
import { platform, Text, View } from "nsh";
import { t } from "../i18n.ts";
import { phaseTone, statusChipText } from "../stores/connection.ts";
import { navigation, tab } from "../stores/navigation.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";

function WindowButton(props: {
  control: "minimize" | "maximize" | "close";
  icon: IconName;
  iconClass: string;
  label: string;
}) {
  return (
    <View
      desktop={{ windowControl: props.control }}
      accessibilityLabel={props.label}
      class={`group h-full w-10 items-center justify-center ${props.control === "close" ? "hover:bg-error-indicator" : "hover:bg-hover"}`}
    >
      <Icon
        name={props.icon}
        class={`${props.iconClass} tint-strong ${props.control === "close" ? "group-hover:tint-primary-foreground" : ""}`}
      />
    </View>
  );
}

const pills = {
  idle: ["bg-pill-bg", "text-pill-text", "bg-pill-text"],
  good: ["bg-success-bg", "text-success", "bg-success"],
  fair: ["bg-warn-bg", "text-warn", "bg-warn"],
  bad: ["bg-danger-bg", "text-danger", "bg-danger"],
};

function StatusPill() {
  const colors = () => pills[phaseTone()];
  return (
    <View
      role="status"
      class={`min-w-0 max-w-[340px] shrink flex-row items-center gap-1.5 self-center rounded-full px-3 py-[5px] ${colors()[0]}`}
    >
      <View class={`size-2 shrink-0 rounded-full ${colors()[2]}`} />
      <Text class={`min-w-0 truncate text-title font-semibold leading-[18px] tabular-nums ${colors()[1]}`}>
        {statusChipText()}
      </Text>
    </View>
  );
}

export function Header() {
  // The help page has no sidebar entry to take its title from.
  const title = () => navigation.find(item => item.key === tab())?.label ?? "nav.help";
  return (
    <View
      desktop={{ windowDrag: true }}
      class="h-[52px] shrink-0 flex-row items-center justify-between gap-4 bg-background pl-6 max-[961px]:pl-4"
    >
      <Text class="text-heading font-[650] tracking-[-0.01em] text-foreground" role="header">
        {t(title())}
      </Text>
      <View class={`h-full flex-row items-stretch gap-3.5 ${platform.os === "macos" ? "pr-5" : ""}`}>
        <StatusPill />
        <If when={platform.os !== "macos"}>
          <View class="h-full flex-row">
            <WindowButton control="minimize" icon="minus" iconClass="size-[18px]" label={t("common.minimize")} />
            <WindowButton control="maximize" icon="square" iconClass="size-[15px]" label={t("app.maximizeOrRestore")} />
            <WindowButton control="close" icon="close" iconClass="size-[18px]" label={t("common.close")} />
          </View>
        </If>
      </View>
    </View>
  );
}
