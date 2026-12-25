// lib/pages/lan_page.dart: LanPage. A conversation is LanChat.tsx, the requests' dialogs
// LanDialogs.tsx.
import { cleanup, effect, safeAreaInsets, Scroll, signal, untracked, View, type JSX } from "nsh";
import { AlertDialog } from "../components/AlertDialog.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { ListTile } from "../components/ListTile.tsx";
import { IconButton, Page } from "../components/Page.tsx";
import { PlainSheet } from "../components/PlainSheet.tsx";
import { QrCode } from "../components/QrCode.tsx";
import { showSnackBar } from "../components/SnackBar.tsx";
import { Spinner } from "../components/Spinner.tsx";
import { Switch } from "../components/Switch.tsx";
import { TextField } from "../components/TextField.tsx";
import { Divider, FilledButton, Gap } from "../components/ui.tsx";
import { lanQrUri, parseLanQr, type LanQrCode } from "../core/index.ts";
import { errorText } from "../errors.ts";
import { t } from "../i18n.ts";
import { nav } from "../nav.ts";
import { lanHost, type DeviceType, type LanDevice, type LanPeer } from "../services/lan.ts";
import { scan } from "../services/scan.ts";
import {
  applySettings,
  connectByQr,
  ensureLan,
  lanDevices,
  lanSettings,
  lanTrusted,
  pairWith,
  trackLanScreen,
  unpair,
} from "../stores/lan.ts";

const deviceIcons: Record<DeviceType, IconName> = {
  desktop: "monitor",
  laptop: "laptop",
  phone: "smartphone",
  tablet: "tablet",
  server: "server",
  tv: "tv",
  unknown: "circleHelp",
};

const deviceIcon = (type: DeviceType | null | undefined) => deviceIcons[type ?? "unknown"];

/** The LAN screens' floating SnackBar. */
export function toast(text: string) {
  showSnackBar(text, { floating: true });
}

const openChat = (fingerprint: string) => nav.push({ name: "lanChat", fingerprint });

export function LanPage() {
  trackLanScreen();
  const insets = safeAreaInsets();
  const ready = signal(false);
  const failure = signal<string | null>(null);
  const pairing = signal<string[]>([]);
  const settingsOpen = signal(false);
  const manualOpen = signal(false);
  const address = signal("");
  const myQr = signal<LanQrCode | null>(null);
  let alive = true;
  cleanup(() => (alive = false));
  // Only while the page is up, as the Flutter page checks `mounted` before its messages.
  const say = (text: string) => {
    if (alive) toast(text);
  };

  void ensureLan().then(
    () => {
      ready.set(true);
      // One unicast sweep of the subnet, for peers multicast does not find.
      void lanHost.scan().catch(() => {});
    },
    error => failure.set(errorText(error))
  );

  const nearby = () =>
    lanDevices().filter(device => !lanTrusted().some(peer => peer.fingerprint === device.fingerprint));
  const empty = () => lanTrusted().length === 0 && nearby().length === 0;

  const pair = async (fingerprint: string) => {
    if (pairing().includes(fingerprint)) return;
    pairing.set([...pairing(), fingerprint]);
    try {
      await pairWith(fingerprint);
      say(t("lan.pairedOk"));
    } catch (error) {
      say(errorText(error));
    } finally {
      pairing.set(pairing().filter(other => other !== fingerprint));
    }
  };
  const scanConnect = async () => {
    const code = await scan(
      { title: t("lan.scanTitle"), hint: t("lan.scanHint"), denied: t("subs.cameraDenied"), failed: t("subs.scanFailed") },
      parseLanQr
    );
    if (!code || !alive) return;
    try {
      const fingerprint = await connectByQr(code);
      say(t("lan.pairedOk"));
      if (alive) openChat(fingerprint);
    } catch (error) {
      say(errorText(error));
    }
  };
  const showMyQr = async () => {
    const code = await lanHost.myQr();
    if (code) myQr.set(code);
    else say(t("lan.qrNoIp"));
  };
  // `svc.refresh` and `svc.scanSubnet`: starting again restarts the Bonjour announcing and browsing.
  const refresh = () => {
    void lanHost
      .start()
      .then(() => lanHost.scan())
      .catch(() => {});
  };
  const openManual = () => {
    settingsOpen.set(false);
    address.set("");
    // After the sheet has gone: it would take the dialog with it.
    setTimeout(() => manualOpen.set(true), 300);
  };
  const submitManual = async () => {
    const value = address().trim();
    manualOpen.set(false);
    if (!value) return;
    try {
      await lanHost.addDevice(value);
      say(t("lan.added"));
    } catch (error) {
      say(errorText(error));
    }
  };

  return (
    <Page
      title={t("lan.title")}
      back
      actions={
        <>
          <IconButton icon="qrCode" size={20} label={t("lan.myQr")} disabled={!ready()} onPress={() => void showMyQr()} />
          <IconButton icon="scanLine" size={20} label={t("lan.scan")} disabled={!ready()} onPress={() => void scanConnect()} />
          <IconButton icon="settings" size={20} label={t("lan.settings")} disabled={!ready()} onPress={() => settingsOpen.set(true)} />
          <IconButton icon="refreshCw" size={20} label={t("common.refresh")} disabled={!ready()} onPress={refresh} />
        </>
      }
    >
      <View class="flex-1 bg-mobile-popover">
        <If
          when={!failure()}
          else={<CenterHint icon="triangleAlert" title={t("lan.startFailed")} hint={failure() ?? ""} />}
        >
          <If
            when={ready()}
            else={
              <View class="flex-1 items-center justify-center">
                <Spinner size={36} />
              </View>
            }
          >
            <If when={!empty()} else={<CenterHint icon="radio" title={t("lan.noDevices")} hint={t("lan.deviceHint")} />}>
              <Scroll class="flex-1">
                <View style={{ padding: 12, paddingBottom: 12 + insets().bottom }}>
                  <If when={lanTrusted().length > 0}>
                    <SectionLabel text={`${t("lan.paired")} · ${lanTrusted().length}`} />
                    <Each of={lanTrusted()}>{peer => <PairedTile peer={peer()} />}</Each>
                  </If>
                  <If when={nearby().length > 0}>
                    <Gap height={8} />
                    <SectionLabel text={`${t("lan.nearby")} · ${nearby().length}`} />
                    <Each of={nearby()}>
                      {device => (
                        <NearbyTile
                          device={device()}
                          pairing={pairing().includes(device().fingerprint)}
                          onPair={() => void pair(device().fingerprint)}
                        />
                      )}
                    </Each>
                  </If>
                </View>
              </Scroll>
            </If>
          </If>
        </If>
      </View>

      <SettingsSheet open={settingsOpen()} onClose={() => settingsOpen.set(false)} onManual={openManual} />

      <AlertDialog
        standard
        // The native field asks for more than the 280 Flutter's dialog comes to here.
        width={280}
        open={manualOpen()}
        title={t("lan.manualConnect")}
        onClose={() => manualOpen.set(false)}
        actions={[
          { label: t("common.cancel"), onPress: () => manualOpen.set(false) },
          { label: t("lan.connect"), onPress: () => void submitManual(), filled: true },
        ]}
      >
        <TextField
          label={t("lan.manualConnect")}
          placeholder={t("lan.manualPlaceholder")}
          keyboardType="url"
          autoFocus
          value={address()}
          onChange={address.set}
          onSubmit={() => void submitManual()}
        />
      </AlertDialog>

      <AlertDialog
        standard
        width={308}
        open={myQr() !== null}
        title={t("lan.myQr")}
        onClose={() => myQr.set(null)}
        actions={[{ label: t("common.done"), onPress: () => myQr.set(null) }]}
      >
        <If when={myQr()}>{code => <MyQr code={code()} />}</If>
      </AlertDialog>
    </Page>
  );
}

function CenterHint(props: { icon: IconName; title: string; hint: string }) {
  return (
    <View class="flex-1 items-center justify-center" style={{ padding: 32 }}>
      <Icon name={props.icon} size={40} class="tint-muted-foreground" />
      <Gap height={12} />
      <Label class="text-foreground" text={props.title} size={14} weight="500" />
      <Gap height={6} />
      <Label class="text-muted-foreground" text={props.hint} size={12} style={{ textAlign: "center" }} />
    </View>
  );
}

function SectionLabel(props: { text: string }) {
  return (
    <View style={{ paddingTop: 12, paddingBottom: 6, paddingHorizontal: 4 }}>
      <Label class="text-muted-foreground" text={props.text} size={12} weight="600" />
    </View>
  );
}

function Card(props: { children: JSX.Element }) {
  return (
    <View class="overflow-hidden bg-card" style={{ borderRadius: 12, marginVertical: 4 }}>
      {props.children}
    </View>
  );
}

function PairedTile(props: { peer: LanPeer }) {
  const device = () => lanDevices().find(other => other.fingerprint === props.peer.fingerprint);
  return (
    <Card>
      <ListTile
        leading={<Icon name={deviceIcon(device()?.deviceType)} class="tint-primary" />}
        title={props.peer.alias}
        subtitle={
          <View class="flex-row items-center">
            <View
              class={`rounded-full ${device() ? "bg-good" : "bg-muted-foreground"}`}
              style={{ width: 7, height: 7, marginRight: 6 }}
            />
            <Label class="text-muted-foreground" text={t(device() ? "lan.online" : "lan.offline")} size={12} />
            <If when={device()}>
              <Label class="truncate text-muted-foreground" text={`  ·  ${device()?.address ?? ""}`} size={12} />
            </If>
          </View>
        }
        trailing={<Icon name="chevronRight" size={18} class="tint-muted-foreground" />}
        onPress={() => openChat(props.peer.fingerprint)}
      />
    </Card>
  );
}

function NearbyTile(props: { device: LanDevice; pairing: boolean; onPair: () => void }) {
  return (
    <Card>
      <ListTile
        leading={<Icon name={deviceIcon(props.device.deviceType)} class="tint-muted-foreground" />}
        title={props.device.alias}
        subtitle={<Label class="text-muted-foreground" text={props.device.address} size={12} />}
        trailing={
          <FilledButton
            label={t(props.pairing ? "lan.pairing" : "lan.pair")}
            icon="link2"
            iconSize={14}
            busy={props.pairing}
            disabled={props.pairing}
            onPress={props.onPair}
          />
        }
      />
    </Card>
  );
}

/** Material's `TextButton.icon` in the error color. */
function UnpairButton(props: { onPress: () => void }) {
  return (
    <View
      role="button"
      onPress={() => props.onPress()}
      class="flex-row items-center rounded-full active:bg-hover"
      style={{ height: 40, paddingLeft: 12, paddingRight: 16, gap: 8 }}
    >
      <Icon name="unlink" size={15} class="tint-bad" />
      <Label class="text-bad" text={t("lan.unpair")} size={14} weight="500" spacing={0.1} />
    </View>
  );
}

/** A `SwitchListTile`: a press on the row toggles it too. */
function SwitchRow(props: { title: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <View
      accessible={false}
      onPress={() => {
        if (!props.disabled) props.onChange(!props.value);
      }}
    >
      <ListTile
        flush
        title={props.title}
        disabled={props.disabled}
        trailing={
          <Switch full label={props.title} value={props.value} disabled={props.disabled} onChange={props.onChange} />
        }
      />
    </View>
  );
}

function SettingsSheet(props: { open: boolean; onClose: () => void; onManual: () => void }) {
  const name = signal("");
  // The field starts with the current name each time the sheet opens.
  effect(() => {
    if (props.open) name.set(untracked(() => lanSettings()?.alias ?? ""));
  });
  const failed = (error: unknown) => toast(errorText(error));
  const saveName = async (announce: boolean) => {
    try {
      await applySettings(lanHost.setAlias(name()));
      if (announce) toast(t("lan.saved"));
    } catch (error) {
      failed(error);
    }
  };
  return (
    <PlainSheet open={props.open} label={t("lan.settings")} onClose={props.onClose}>
      <Label class="text-foreground" text={t("lan.settings")} size={17} weight="700" />
      <Gap height={14} />
      <Label class="text-muted-foreground" text={t("lan.deviceName")} size={12} />
      <Gap height={6} />
      <TextField
        label={t("lan.deviceName")}
        dense
        value={name()}
        onChange={value => name.set(value.slice(0, 64))}
        onSubmit={() => void saveName(false)}
        suffix={<IconButton icon="check" size={18} label={t("common.save")} onPress={() => void saveName(true)} />}
      />
      <SwitchRow
        title={t("lan.discoverable")}
        value={lanSettings()?.discoverable ?? false}
        onChange={on => void applySettings(lanHost.setDiscoverable(on)).catch(failed)}
      />
      <SwitchRow
        title={t("lan.acceptIncoming")}
        value={lanSettings()?.acceptIncoming ?? false}
        onChange={on => void applySettings(lanHost.setAcceptIncoming(on)).catch(failed)}
      />
      <SwitchRow
        title={t("lan.autoAccept")}
        value={lanSettings()?.autoAccept ?? false}
        disabled={!lanSettings()?.acceptIncoming}
        onChange={on => void applySettings(lanHost.setAutoAccept(on)).catch(failed)}
      />
      <Divider />
      <ListTile
        flush
        leading={<Icon name="link2" class="tint-primary" />}
        title={t("lan.manualConnect")}
        subtitle={<Label class="text-muted-foreground" text={t("lan.manualHint")} size={12} />}
        trailing={<Icon name="chevronRight" size={18} class="tint-muted-foreground" />}
        onPress={props.onManual}
      />
      <Divider />
      <Label class="text-muted-foreground" text={`${t("lan.paired")} · ${lanTrusted().length}`} size={12} />
      <If when={lanTrusted().length === 0}>
        <View style={{ paddingVertical: 8 }}>
          <Label class="text-muted-foreground" text={t("lan.noPaired")} size={13} />
        </View>
      </If>
      <Each of={lanTrusted()}>
        {peer => (
          <ListTile
            flush
            title={peer().alias}
            trailing={<UnpairButton onPress={() => void unpair(peer().fingerprint).catch(failed)} />}
          />
        )}
      </Each>
    </PlainSheet>
  );
}

function MyQr(props: { code: LanQrCode }) {
  return (
    <View class="items-center">
      <View style={{ padding: 12, borderRadius: 12, backgroundColor: "#ffffff" }}>
        <QrCode data={lanQrUri(props.code)} size={220} label={t("lan.myQr")} />
      </View>
      <Gap height={14} />
      <Label class="text-foreground" text={props.code.alias} size={15} weight="600" />
      <Gap height={2} />
      <Label class="text-muted-foreground" text={`${props.code.ip}:${props.code.port}`} size={12} />
      <Gap height={10} />
      <Label class="text-muted-foreground" text={t("lan.myQrHint")} size={12} style={{ textAlign: "center" }} />
    </View>
  );
}
