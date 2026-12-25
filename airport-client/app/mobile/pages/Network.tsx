// NetworkPage in lib/pages/settings_page.dart.
import { effect, host, lifecycle, platform, signal, View } from "nsh";
import { AlertDialog } from "../components/AlertDialog.tsx";
import { Label } from "../components/Label.tsx";
import { OptionSheet, PickerOption } from "../components/OptionSheet.tsx";
import { Page } from "../components/Page.tsx";
import { RowDivider, SettingsList, SettingsRow } from "../components/settings.tsx";
import { Switch } from "../components/Switch.tsx";
import { TextField } from "../components/TextField.tsx";
import type { IconName } from "../components/Icon.tsx";
import { t } from "../i18n.ts";
import { open } from "../nav.ts";
import { ruleSets } from "../stores/ruleSets.ts";
import {
  bypassLan,
  dnsHijack,
  parseTunMtu,
  recoverNetwork,
  setSwitch,
  setTunMtu,
  setTunStack,
  tunIpv6,
  tunMtu,
  tunStack,
  tunStackLabels,
  tunStacks,
  type NetworkSwitch,
} from "../stores/settings.ts";

const switches: { key: NetworkSwitch; icon: IconName; title: string; value: () => boolean }[] = [
  { key: "tunIpv6", icon: "globe", title: "settings.ipv6", value: tunIpv6 },
  { key: "dnsHijack", icon: "shield", title: "settings.dnsHijack", value: dnsHijack },
  { key: "recoverNetwork", icon: "refreshCw", title: "settings.recoverNetwork", value: recoverNetwork },
  { key: "bypassLan", icon: "network", title: "settings.bypassLan", value: bypassLan },
];

export function NetworkPage() {
  const stackSheet = signal(false);
  const mtuDialog = signal(false);
  const mtuText = signal("");
  const mtuInvalid = signal(false);

  const editMtu = () => {
    mtuText.set(String(tunMtu()));
    mtuInvalid.set(false);
    mtuDialog.set(true);
  };
  const saveMtu = () => {
    const mtu = parseTunMtu(mtuText());
    if (mtu === null) {
      mtuInvalid.set(true);
      return;
    }
    mtuDialog.set(false);
    setTunMtu(mtu);
  };

  return (
    <Page title={t("settings.network")} back>
      <SettingsList>
        <SettingsRow icon="waypoints" title={t("settings.tunStack")} value={tunStack()} onPress={() => stackSheet.set(true)} />
        <RowDivider />
        <SettingsRow icon="gauge" title={t("settings.mtu")} value={String(tunMtu())} onPress={editMtu} />
        <Each of={switches}>
          {item => (
            <View>
              <RowDivider />
              <SettingsRow
                icon={item().icon}
                title={t(item().title)}
                trailing={
                  <Switch value={item().value()} label={t(item().title)} onChange={value => setSwitch(item().key, value)} />
                }
              />
            </View>
          )}
        </Each>
        <If when={platform.os === "android"}>
          <RowDivider />
          <AlwaysOnVpnRow />
        </If>
        <RowDivider />
        <SettingsRow
          icon="listFilter"
          title={t("settings.rules")}
          value={t("settings.subCount", { n: ruleSets().length })}
          onPress={() => open("ruleSets")}
        />
      </SettingsList>

      <OptionSheet open={stackSheet()} title={t("settings.tunStack")} onClose={() => stackSheet.set(false)}>
        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <Label class="text-muted-foreground" text={t("settings.tunStackHelp")} size={13} />
        </View>
        <Each of={tunStacks}>
          {stack => (
            <PickerOption
              label={tunStackLabels[stack()]}
              selected={tunStack() === stack()}
              onPress={() => {
                setTunStack(stack());
                stackSheet.set(false);
              }}
            />
          )}
        </Each>
      </OptionSheet>

      <AlertDialog
        open={mtuDialog()}
        title={t("settings.mtu")}
        onClose={() => mtuDialog.set(false)}
        actions={[
          { label: t("common.cancel"), onPress: () => mtuDialog.set(false) },
          { label: t("common.save"), onPress: saveMtu },
        ]}
      >
        <TextField
          value={mtuText()}
          label={t("settings.mtu")}
          keyboardType="number-pad"
          autoFocus
          error={mtuInvalid() ? t("settings.mtuInvalid") : undefined}
          onChange={text => mtuText.set(text)}
          onSubmit={saveMtu}
        />
      </AlertDialog>
    </Page>
  );
}

/** Android's always-on VPN is a system setting: the switch shows it and opens the screen for it. */
function AlwaysOnVpnRow() {
  const on = signal(false);
  // Asked again on coming back, as the setting is changed outside the app.
  effect(() => {
    if (lifecycle() === "active") void host.call<boolean>("app.alwaysOnVpn").then(value => on.set(value));
  });
  const open = () => void host.call("app.openVpnSettings");
  return (
    <SettingsRow
      icon="power"
      title={t("settings.alwaysOnVpn")}
      trailing={<Switch value={on()} label={t("settings.alwaysOnVpn")} onChange={open} />}
    />
  );
}
