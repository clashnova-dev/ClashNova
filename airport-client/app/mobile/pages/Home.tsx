// lib/pages/home_page.dart, the phone layout: the connect hero, the routing mode and the menu.
import { computed, createMotion, Image, safeAreaInsets, Scroll, View } from "nsh";
import { Page, IconButton } from "../components/Page.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { Divider, FilledButton, Gap, MenuTile, Pill } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { open } from "../nav.ts";
import progress from "../icons/progress.svg";
import {
  activeConnectionCount,
  busy,
  connected,
  connecting,
  formatRate,
  noticeText,
  phase,
  routeModes,
  speed,
  uptimeSeconds,
  type Phase,
} from "../stores/app.ts";
import { latencies } from "../stores/probe.ts";
import { activeNodes, currentNode, externalSubs } from "../stores/subscriptions.ts";
import { currentMode, setRouteMode, toggleConnect } from "../stores/tunnel.ts";
import { latencyTone, tones, type Tone } from "../theme.ts";

const phaseTones: Record<Phase, Tone> = {
  connected: "good",
  connecting: "fair",
  preparing: "fair",
  reconnecting: "fair",
  disconnecting: "fair",
  failed: "bad",
  idle: "idle",
};

function statusKey(value: Phase): string {
  switch (value) {
    case "connected":
      return "status.connected";
    case "connecting":
    case "preparing":
    case "reconnecting":
      return "status.connecting";
    case "disconnecting":
      return "status.disconnecting";
    case "failed":
      return "status.failed";
    case "idle":
      return "status.idle";
  }
}

function uptimeText(total: number): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return h > 0 ? `${two(h)}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

function SubLine() {
  const label = () => currentNode()?.name || t("home.autoSelect");
  return (
    <If
      when={connected()}
      else={<Label class="line-clamp-2 text-muted-foreground" text={noticeText()} size={13} />}
    >
      <Label class="truncate text-muted-foreground" text={`${label()} · ${uptimeText(uptimeSeconds())}`} size={13} />
    </If>
  );
}

/** Quiet rings around a disc, with a status dot; the disc fills once connected. */
function PowerDial() {
  const isBusy = () => connecting() || busy();
  const filled = () => connected() || isBusy();
  const spin = createMotion({ enter: "spin" });
  return (
    <View accessibilityElementsHidden onPress={() => toggleConnect()} style={{ width: 104, height: 104 }}>
      <View class="absolute rounded-full bg-card" style={{ left: 0, top: 0, width: 104, height: 104 }} />
      <View class="absolute rounded-full border border-line" style={{ left: 10, top: 10, width: 84, height: 84 }} />
      <View
        class={`absolute items-center justify-center rounded-full border ${filled() ? "border-transparent bg-primary" : "border-border bg-background"}`}
        style={{ left: 21, top: 21, width: 62, height: 62 }}
      >
        <If
          when={isBusy()}
          else={<Icon name="power" size={28} class={filled() ? "tint-primary-foreground" : "tint-muted-foreground"} />}
        >
          <View style={spin.style}>
            <Image src={progress} class="tint-primary-foreground" style={{ width: 26, height: 26 }} />
          </View>
        </If>
      </View>
      <View
        class={`absolute rounded-full border-2 border-card ${tones[phaseTones[phase()]].fill}`}
        style={{ right: 12, bottom: 12, width: 12, height: 12 }}
      />
    </View>
  );
}

function SpeedMetric(props: { icon: IconName; tint: string; label: string; value: string }) {
  return (
    <View class="flex-1">
      <Label
        class="truncate text-foreground"
        text={props.value}
        size={22}
        weight="700"
        spacing={-0.3}
        style={{ fontVariant: ["tabular-nums"] }}
      />
      <Gap height={2} />
      <View class="flex-row items-center">
        <Icon name={props.icon} size={14} class={props.tint} />
        <Gap width={4} />
        <Label class="text-muted-foreground" text={props.label} size={12} />
      </View>
    </View>
  );
}

function ConnectHero() {
  return (
    <View>
      <View class="flex-row items-center">
        <View class="flex-1">
          <Label
            class="truncate text-foreground"
            text={t(statusKey(phase()))}
            size={32}
            weight="700"
            height={1.25}
            spacing={-0.5}
          />
          <Gap height={2} />
          <SubLine />
        </View>
        <Gap width={12} />
        <PowerDial />
      </View>
      <Gap height={28} />
      <FilledButton
        pill
        disabled={busy()}
        label={t(connected() ? "home.disconnect" : "home.connect")}
        onPress={() => toggleConnect()}
      />
      <If when={connected()}>
        <Gap height={16} />
        <View class="flex-row border-t border-line" style={{ paddingTop: 14 }}>
          <SpeedMetric icon="arrowDown" tint="tint-download" label={t("home.down")} value={formatRate(speed().down)} />
          <Gap width={12} />
          <SpeedMetric icon="arrowUp" tint="tint-upload" label={t("home.up")} value={formatRate(speed().up)} />
        </View>
      </If>
    </View>
  );
}

function ModeSelector() {
  return (
    <View>
      <View style={{ paddingLeft: 2, paddingBottom: 8 }}>
        <Label class="text-muted-foreground" text={t("home.routeMode")} size={12} />
      </View>
      <View class="flex-row rounded-lg bg-mobile-pill-bg" style={{ padding: 3 }}>
        <Each of={routeModes}>
          {value => (
            <View
              role="button"
              accessibilityState={{ selected: currentMode() === value() }}
              onPress={() => setRouteMode(value())}
              class={`flex-1 items-center justify-center transition-colors ${currentMode() === value() ? "bg-raised" : ""}`}
              style={{ paddingVertical: 10, borderRadius: 6 }}
            >
              <Label
                class={currentMode() === value() ? "text-foreground" : "text-muted-foreground"}
                text={t(`mode.${value().toLowerCase()}`)}
                size={13}
                weight={currentMode() === value() ? "600" : "500"}
              />
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

function CurrentNodeTile() {
  const ms = computed(() => {
    const node = currentNode();
    return node ? latencies()[node.id] : undefined;
  });
  const title = () => currentNode()?.name || t("home.autoSelect");
  const subtitle = () => {
    if (activeNodes().length === 0) return t("home.noNodeHint");
    const node = currentNode();
    return node ? t("home.currentNode", { detail: node.detail }) : t("home.autoDesc");
  };
  return (
    <MenuTile
      icon="layers"
      title={title()}
      subtitle={subtitle()}
      trailing={
        <If when={(ms() ?? -1) >= 0}>
          <Pill label={`${ms()} ms`} tone={latencyTone(ms()!)} />
        </If>
      }
      onPress={() => open("nodes")}
    />
  );
}

function SectionTiles() {
  return (
    <View>
      <CurrentNodeTile />
      <Divider />
      <MenuTile
        icon="rss"
        title={t("home.subscription")}
        subtitle={t("home.subsSubtitle", { n: externalSubs().length })}
        onPress={() => open("subscriptions")}
      />
      <Divider />
      <MenuTile
        icon="network"
        title={t("home.connections")}
        subtitle={t("home.connSubtitle", { n: activeConnectionCount() })}
        onPress={() => open("connections")}
      />
      <Divider />
      <MenuTile icon="scrollText" title={t("home.logs")} subtitle={t("home.logsSubtitle")} onPress={() => open("logs")} />
      <Divider />
      <MenuTile icon="share2" title={t("home.lan")} subtitle={t("home.lanSubtitle")} onPress={() => open("lan")} />
    </View>
  );
}

export function HomePage() {
  const insets = safeAreaInsets();
  return (
    <Page
      title="ClashNova"
      actions={
        <View class="flex-row">
          <IconButton icon="settings" label={t("settings.title")} onPress={() => open("settings")} />
          <Gap width={4} />
        </View>
      }
    >
      <Scroll class="flex-1">
        <View style={{ padding: 20, paddingBottom: 20 + insets().bottom }}>
          <ConnectHero />
          <Gap height={16} />
          <ModeSelector />
          <Gap height={16} />
          <Divider />
          <SectionTiles />
        </View>
      </Scroll>
    </Page>
  );
}
