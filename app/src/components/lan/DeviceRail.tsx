// The device bar of pages/lan: the paired and the nearby devices, with the drawer of ways to add one
// sliding up inside it.
import { createMotion, Scroll, signal, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import type { Lan, Peer } from "../../hooks/useLan.ts";
import { t } from "../../i18n.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { tip } from "../../ui/tip.tsx";
import { deviceIcon, Dot, IconAction } from "./parts.tsx";

export type Adding = "search" | "qr" | "manual" | "paired";

export function DeviceRail(props: {
  lan: Lan;
  drawer: boolean;
  onDrawer: (open: boolean) => void;
  onAdd: (way: Adding) => void;
  onSettings: () => void;
}) {
  const pairedOpen = signal(true);
  const nearbyOpen = signal(true);
  const local = () => {
    const device = props.lan.localDevice();
    const settings = props.lan.settings();
    return device && settings
      ? {
          on: settings.discoverable,
          text: `${device.alias} · ${t(settings.discoverable ? "lan.visible" : "lan.hidden")}`,
        }
      : null;
  };
  const close = () => props.onDrawer(false);

  return (
    <View class="min-h-0 w-[30%] min-w-[264px] max-w-[304px] shrink-0 overflow-hidden border-r border-line bg-background">
      <View class="min-h-14 flex-row items-center gap-2 px-3 py-2.5">
        <View class="min-w-0 flex-1 flex-row items-center gap-[7px]" onMouseUp={close}>
          <Text class="shrink truncate text-body font-semibold text-foreground" role="header">
            {t("lan.devices")}
          </Text>
          <If when={local()}>
            {state => (
              <View role="image" accessibilityLabel={state().text} tooltip={tip(state().text)}>
                <Dot on={state().on} />
              </View>
            )}
          </If>
        </View>
        <View class="shrink-0 flex-row items-center gap-0.5">
          <IconAction
            icon="refresh"
            label={t("lan.refresh")}
            class="size-7"
            disabled={props.lan.busy()}
            spinning={props.lan.busy()}
            onPress={() => {
              close();
              void props.lan.refresh();
            }}
          />
          <IconAction
            icon="plus"
            label={t("lan.addDevice")}
            class="size-7"
            iconClass="size-[17px]"
            active={props.drawer}
            onPress={() => props.onDrawer(!props.drawer)}
          />
          <IconAction icon="cog" label={t("lan.settingsTitle")} class="size-7" onPress={props.onSettings} />
        </View>
      </View>

      <View class="min-h-0 flex-1" onMouseUp={close}>
        <Scroll class="flex-1">
          <View class="px-2 pb-3 pt-1">
            <SectionToggle
              label={t("lan.pairedSection")}
              count={props.lan.paired().length}
              open={pairedOpen()}
              onPress={() => pairedOpen.set(!pairedOpen())}
            />
            <If when={pairedOpen()}>
              <View class="gap-0.5">
                <Each of={props.lan.paired()} key={(peer: Peer) => peer.fingerprint}>
                  {peer => (
                    <PairedRow
                      peer={peer()}
                      active={props.lan.selected() === peer().fingerprint}
                      onPress={() => props.lan.select(peer().fingerprint)}
                    />
                  )}
                </Each>
              </View>
              <If when={!props.lan.paired().length}>
                <Text class="mx-2.5 text-caption text-muted-foreground">{t("lan.noPairedHint")}</Text>
              </If>
            </If>

            {/* The stylesheet's margins collapse here: 8 points under a device or a closed heading,
                12 under the empty hint. The heading below brings 2 of them itself. */}
            <View class={!pairedOpen() ? "mt-[3px]" : props.lan.paired().length ? "mt-1.5" : "mt-2.5"}>
              <SectionToggle
                label={t("lan.discoveredSection")}
                count={props.lan.nearby().length}
                open={nearbyOpen()}
                onPress={() => nearbyOpen.set(!nearbyOpen())}
              />
              <If when={nearbyOpen()}>
                <View class="gap-0.5">
                  <Each of={props.lan.nearby()} key={device => device.fingerprint}>
                    {device => (
                      <View class="min-h-[52px] flex-row items-center gap-2 rounded-field px-2.5 py-2">
                        <View class="w-[26px] items-center">
                          <Icon name={deviceIcon(device().deviceType)} class="size-5 tint-muted-foreground" />
                        </View>
                        <View class="min-w-0 flex-1 gap-[3px]">
                          <Text class="truncate text-body font-medium text-foreground" tooltip={tip(device().alias)}>
                            {device().alias}
                          </Text>
                          <Text class="truncate text-caption text-muted-foreground" tooltip={tip(device().address)}>
                            {device().address}
                          </Text>
                        </View>
                        <Press
                          disabled={!!props.lan.pairingFp() || !props.lan.ready()}
                          accessibilityLabel={`${t("lan.pair")} · ${device().alias}`}
                          accessibilityState={{ busy: props.lan.pairingFp() === device().fingerprint }}
                          onPress={() => void props.lan.pair(device().fingerprint)}
                          class="h-7 shrink-0 flex-row items-center gap-1 rounded-field px-1.5 enabled:hover:bg-selected disabled:opacity-60"
                        >
                          <Icon name="link2" class="size-[13px] tint-accent-text" />
                          <Text class="text-caption text-accent-text">
                            {t(props.lan.pairingFp() === device().fingerprint ? "lan.pairing" : "lan.pair")}
                          </Text>
                        </Press>
                      </View>
                    )}
                  </Each>
                </View>
                <If when={!props.lan.nearby().length}>
                  <View role="status" class="items-center gap-2 px-2.5 pb-6 pt-[22px]">
                    <Icon name="radio" class="size-[26px] tint-muted-foreground opacity-85" />
                    <Text class="text-center text-body text-muted-foreground">
                      {t(props.lan.busy() ? "lan.searching" : "lan.nearbyEmpty")}
                    </Text>
                  </View>
                </If>
              </If>
            </View>
          </View>
        </Scroll>
      </View>

      <If when={props.drawer}>
        <Drawer onClose={close} onPick={props.onAdd} />
      </If>
    </View>
  );
}

function SectionToggle(props: { label: string; count: number; open: boolean; onPress: () => void }) {
  return (
    <Press
      accessibilityState={{ expanded: props.open }}
      onPress={() => props.onPress()}
      class="group mx-2.5 mb-[3px] mt-0.5 h-8 flex-row items-center gap-1 text-muted-foreground hover:text-foreground"
    >
      <Text class="text-caption font-medium">{props.label}</Text>
      <Text class="text-caption">{`· ${props.count}`}</Text>
      <View class="ml-auto">
        <Icon
          name={props.open ? "chevronDown" : "chevronRight"}
          class="size-3.5 tint-muted-foreground group-hover:tint-foreground"
        />
      </View>
    </Press>
  );
}

function PairedRow(props: { peer: Peer; active: boolean; onPress: () => void }) {
  return (
    <Press
      accessibilityState={{ selected: props.active }}
      onPress={() => props.onPress()}
      class={`min-h-[52px] flex-row items-center gap-2 rounded-field px-2.5 py-2 text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${props.active ? "bg-nav-on" : "hover:bg-hover hover:text-accent-text"}`}
    >
      <View class="w-[26px] items-center">
        <Icon
          name={deviceIcon(props.peer.deviceType)}
          class={`size-5 ${props.active ? "tint-accent-text" : "tint-muted-foreground"}`}
        />
      </View>
      <View class="min-w-0 flex-1 gap-[3px]">
        <Text
          class={`truncate text-body font-medium ${props.active ? "text-accent-text" : ""}`}
          tooltip={tip(props.peer.alias)}
        >
          {props.peer.alias}
        </Text>
        <View class="flex-row items-center gap-[5px]">
          <Dot on={props.peer.online} />
          <Text class="shrink truncate text-caption text-muted-foreground" tooltip={tip(props.peer.address)}>
            {t(props.peer.online ? "lan.peerOnline" : "lan.peerOffline") +
              (props.peer.online && props.peer.address ? ` · ${props.peer.address}` : "")}
          </Text>
        </View>
      </View>
    </Press>
  );
}

const ways: {
  way: Adding;
  icon: IconName;
  label: "lan.searchNearby" | "lan.myQr" | "lan.manualConnect" | "lan.managePaired";
}[] = [
  { way: "search", icon: "radio", label: "lan.searchNearby" },
  { way: "qr", icon: "qrCode", label: "lan.myQr" },
  { way: "manual", icon: "link2", label: "lan.manualConnect" },
  { way: "paired", icon: "shieldCheck", label: "lan.managePaired" },
];

function Drawer(props: { onClose: () => void; onPick: (way: Adding) => void }) {
  const rise = createMotion({ enter: { duration: 200, keyframes: { opacity: [0, 1], translateY: [240, 0] } } });
  return (
    <View
      style={rise.style}
      class="absolute bottom-0 left-0 right-0 gap-0.5 rounded-t-[14px] border-t border-line bg-background px-2 pb-3 pt-2.5 shadow-hover dark:shadow-hover-dark"
    >
      <View class="flex-row justify-end px-0.5 pb-0.5">
        <IconAction icon="close" label={t("common.close")} plain onPress={props.onClose} />
      </View>
      <Each of={ways}>
        {item => (
          <Press
            onPress={() => props.onPick(item().way)}
            class="flex-row items-center gap-3 rounded-field px-2 py-[9px] hover:bg-hover"
          >
            <View class="size-[30px] shrink-0 items-center justify-center rounded-field border border-line bg-surface">
              <Icon name={item().icon} class="size-4 tint-muted-foreground" />
            </View>
            <Text class="min-w-0 flex-1 truncate text-body font-medium text-foreground">{t(item().label)}</Text>
            <Icon name="chevronRight" class="size-4 shrink-0 tint-muted-foreground" />
          </Press>
        )}
      </Each>
    </View>
  );
}
