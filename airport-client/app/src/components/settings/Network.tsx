// Proxy handling, routing and the local listener (the "Network" group): the first card takes effect
// at once, the rest is a draft saved from the bar at the bottom.
import { platform, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import type { ConnectionMode } from "../../../../src/bridge/generated/bindings.ts";
import type { RouteMode } from "../../../../src/lib/profile-config.ts";
import type { DnsDomestic, DnsMode, DnsRemote, TunStack } from "../../../../src/lib/network-settings.ts";
import { t, tx } from "../../i18n.ts";
import { confirm } from "../../stores/confirmation.ts";
import { setConnectionMode, setRouteMode } from "../../stores/connection.ts";
import { busy, connected, connectionMode, networkSettings } from "../../stores/core.ts";
import { probeConcurrency, routeMode, savePreferences } from "../../stores/preferences.ts";
import {
  diagnosticBusy,
  draftAllowLan,
  draftProxyPort,
  draftTun,
  draftTunExclude,
  draftTunMtu,
  localProxyAddress,
  networkDirty,
  networkError,
  networkLoaded,
  proxyDiagnostic,
  refreshProxyDiagnostics,
  saveNetworkSettings,
  setTun,
} from "../../stores/settings.ts";
import { tunBusy } from "../../stores/tun.ts";
import { Button } from "../../ui/Button.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { SelectMenu } from "../../ui/SelectMenu.tsx";
import { ToggleSwitch } from "../../ui/ToggleSwitch.tsx";
import { LanAddresses } from "./LanAddresses.tsx";
import { Card, NumberInput, SettingRow } from "./parts.tsx";
import { TunService } from "./TunService.tsx";

/** Changing how traffic is handled interrupts it, so it is asked about first. */
async function changeMode(value: ConnectionMode) {
  const previous = connectionMode();
  if (previous === value || busy()) return;
  const approved = await confirm({
    title: "confirmation.proxyTitle",
    body: "confirmation.proxyBody",
    confirmLabel: "confirmation.continue",
  });
  if (approved && !busy() && connectionMode() === previous) await setConnectionMode(value);
}

async function changeRoute(value: RouteMode) {
  const previous = routeMode();
  if (previous === value || busy()) return;
  const approved = await confirm({
    title: "confirmation.routingTitle",
    body: "confirmation.routingBody",
    confirmLabel: "confirmation.continue",
  });
  if (approved && !busy() && routeMode() === previous) await setRouteMode(value);
}

function Concurrency() {
  const text = signal(untracked(() => String(probeConcurrency())));
  function commit() {
    const value = Math.min(64, Math.max(1, Math.round(Number(text()) || 16)));
    probeConcurrency.set(value);
    text.set(String(value));
    savePreferences();
  }
  return <NumberInput label={t("settings.testConcurrency")} value={text()} onChange={text.set} onCommit={commit} />;
}

const locked = () => busy() || connected() || !networkLoaded();

export function Network() {
  return (
    <View class="gap-6">
      <Card title={t("settings.connectionSettings")}>
        <SettingRow label={t("common.proxyHandling")} help={t("settings.systemProxyCannotCaptureWebrtc")} first>
          <SegmentedControl
            setting
            value={connectionMode()}
            label={t("common.proxyHandling")}
            disabled={busy() || tunBusy()}
            options={[
              { value: "system", label: t("common.systemProxy") },
              { value: "tun", label: "TUN" },
              { value: "manual", label: t("settings.manualProxy") },
            ]}
            onChange={value => void changeMode(value as ConnectionMode)}
          />
        </SettingRow>
        <If when={connectionMode() === "tun"}>
          <TunService disabled={busy() || connected()} />
        </If>
        <SettingRow label={t("common.routing")}>
          <SegmentedControl
            setting
            value={routeMode()}
            label={t("common.routing")}
            disabled={busy()}
            options={[
              { value: "rule", label: t("settings.ruleMode") },
              { value: "global", label: t("settings.globalMode") },
              { value: "direct", label: t("connections.direct") },
            ]}
            onChange={value => void changeRoute(value as RouteMode)}
          />
        </SettingRow>
        <SettingRow label={t("settings.systemProxyCheck")} note={tx(proxyDiagnostic())}>
          <Button
            label={t("settings.checkAgain")}
            disabled={diagnosticBusy() || busy()}
            onPress={() => void refreshProxyDiagnostics()}
          />
        </SettingRow>
        <SettingRow label={t("settings.localProxy")}>
          <View class="shrink-0" selectable>
            <Text class="font-mono text-[13px] tabular-nums text-muted-foreground">{localProxyAddress()}</Text>
          </View>
        </SettingRow>
        <SettingRow label={t("settings.testConcurrency")} help={t("settings.testConcurrencyHelp")}>
          <Concurrency />
        </SettingRow>
      </Card>
      <Card title={t("settings.localAccess")}>
        <SettingRow label={t("settings.allowLan")} help={t("settings.allowOtherDevicesOnYour")} first>
          <ToggleSwitch
            compact
            checked={draftAllowLan()}
            label={t("settings.allowLan")}
            disabled={locked()}
            onChange={draftAllowLan.set}
          />
        </SettingRow>
        <If when={draftAllowLan()}>
          <LanAddresses port={draftProxyPort()} pending={networkDirty()} />
        </If>
        <SettingRow label={t("settings.proxyPort")} help={t("settings.sharedHttpAndSocksPort")}>
          <NumberInput
            label={t("settings.proxyPort")}
            value={draftProxyPort()}
            disabled={locked()}
            onChange={draftProxyPort.set}
            onSubmit={() => void saveNetworkSettings()}
          />
        </SettingRow>
      </Card>
      <If when={connectionMode() === "tun"}>
        <TunOptions />
      </If>
    </View>
  );
}

function TunOptions() {
  const toggle = (key: "strictRoute" | "killSwitch" | "ipv6" | "autoRedirect", label: string, help: string) => (
    <SettingRow label={label} help={help}>
      <ToggleSwitch
        compact
        checked={draftTun()[key]}
        label={label}
        disabled={locked()}
        onChange={value => setTun(key, value)}
      />
    </SettingRow>
  );
  return (
    <View class="gap-6">
      <Card title={t("settings.tunOptions")}>
        <SettingRow label={t("settings.tunStack")} help={t("settings.tunStackHelp")} first>
          <SegmentedControl
            setting
            value={draftTun().stack}
            label={t("settings.tunStack")}
            disabled={locked()}
            options={[
              { value: "sing-tun", label: "sing-tun" },
              { value: "mixed", label: "Mixed" },
              { value: "system", label: "System" },
              { value: "gvisor", label: "gVisor" },
            ]}
            onChange={value => setTun("stack", value as TunStack)}
          />
        </SettingRow>
        <SettingRow label={t("settings.tunMtu")} help={t("settings.tunMtuHelp")}>
          <NumberInput
            label={t("settings.tunMtu")}
            value={draftTunMtu()}
            disabled={locked()}
            onChange={draftTunMtu.set}
            onSubmit={() => void saveNetworkSettings()}
          />
        </SettingRow>
        {toggle("strictRoute", t("settings.tunStrictRoute"), t("settings.tunStrictRouteHelp"))}
        {toggle("killSwitch", t("settings.tunKillSwitch"), t("settings.tunKillSwitchHelp"))}
        {toggle("ipv6", t("settings.tunIpv6"), t("settings.tunIpv6Help"))}
        <If when={platform.os === "linux"}>
          {toggle("autoRedirect", t("settings.tunAutoRedirect"), t("settings.tunAutoRedirectHelp"))}
        </If>
        <SettingRow label={t("settings.tunExclude")} help={t("settings.tunExcludeHelp")} alignTop>
          <Input
            value={draftTunExclude()}
            accessibilityLabel={t("settings.tunExclude")}
            readonly={locked()}
            multiline
            autoCorrect={false}
            autoCapitalize="none"
            placeholder="192.168.0.0/16"
            onChange={event => draftTunExclude.set(event.value)}
            class={`h-[78px] w-[280px] max-w-[55%] shrink-0 rounded-field border border-border bg-background px-3 py-2 font-mono text-body text-strong focus:border-selected-border placeholder:text-muted-foreground ${locked() ? "opacity-50" : ""}`}
          />
        </SettingRow>
      </Card>
      <Card title={t("settings.dnsSettings")}>
        <SettingRow label={t("settings.dnsMode")} help={t("settings.dnsModeHelp")} first>
          <SegmentedControl
            setting
            value={draftTun().dnsMode}
            label={t("settings.dnsMode")}
            disabled={locked()}
            options={[
              { value: "fakeip", label: t("settings.dnsFakeip") },
              { value: "remote", label: t("settings.dnsReal") },
            ]}
            onChange={value => setTun("dnsMode", value as DnsMode)}
          />
        </SettingRow>
        <SettingRow label={t("settings.dnsDomestic")}>
          <SelectMenu
            value={draftTun().dnsDomestic}
            label={t("settings.dnsDomestic")}
            disabled={locked()}
            class="w-[200px] min-w-[200px]"
            options={[
              { value: "local", label: t("settings.dnsLocal") },
              { value: "ali", label: "AliDNS" },
              { value: "dnspod", label: "DNSPod" },
            ]}
            onChange={value => setTun("dnsDomestic", value as DnsDomestic)}
          />
        </SettingRow>
        <If when={draftTun().dnsMode === "remote"}>
          <SettingRow label={t("settings.dnsRemote")}>
            <SelectMenu
              value={draftTun().dnsRemote}
              label={t("settings.dnsRemote")}
              disabled={locked()}
              class="w-[200px] min-w-[200px]"
              options={[
                { value: "cloudflare", label: "Cloudflare" },
                { value: "google", label: "Google" },
                { value: "quad9", label: "Quad9" },
              ]}
              onChange={value => setTun("dnsRemote", value as DnsRemote)}
            />
          </SettingRow>
        </If>
      </Card>
    </View>
  );
}

/** Stays at the foot of the panel while the page scrolls. */
export function NetworkSaveBar() {
  return (
    <View class="gap-1.5 border-t border-line bg-background pt-3 pb-2.5">
      <View class="min-h-9 flex-row items-center justify-between gap-4">
        <Text class="min-w-0 shrink text-caption leading-[1.6] text-muted-foreground">
          {t(
            connected()
              ? "settings.disconnectToChangeNetworkSettings"
              : networkSettings()?.allowLan
                ? "settings.lanDevicesUseThisComputers"
                : "settings.onlyThisComputerCanAccess"
          )}
        </Text>
        <Button
          variant="primary"
          label={t("settings.saveNetworkSettings")}
          class="shrink-0 px-3.5"
          disabled={busy() || connected() || !networkLoaded() || !networkDirty()}
          onPress={() => void saveNetworkSettings()}
        />
      </View>
      <If when={networkError()}>
        <Text role="alert" class="text-caption leading-[1.6] text-danger">
          {tx(networkError())}
        </Text>
      </If>
    </View>
  );
}
