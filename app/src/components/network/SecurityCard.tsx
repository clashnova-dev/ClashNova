// The "network security" card of pages/network-check: how traffic is taken over, the protections TUN adds, and
// the one-click repair with its dialog.
import { Text, View, windowSize, type JSX } from "nsh";
import { Button as Press, Dialog } from "nsh/base";
import { REPAIR_KEYS, type RepairKey, type RepairStatus } from "../../../../src/lib/network-repair.ts";
import type { MessageKey } from "../../../../src/i18n/index.ts";
import type { NetworkRepairState } from "../../hooks/useNetworkRepair.ts";
import { t, tx } from "../../i18n.ts";
import { setConnectionMode } from "../../stores/connection.ts";
import { busy, connected, connectionMode, guardArmed, networkSettings } from "../../stores/core.ts";
import { openTab } from "../../stores/navigation.ts";
import { confirm } from "../../stores/confirmation.ts";
import { networkError, networkLoaded, setTunProtection } from "../../stores/settings.ts";
import type { ConnectionMode } from "../../../../src/bridge/generated/bindings.ts";
import { Button } from "../../ui/Button.tsx";
import { HelpTip } from "../../ui/HelpTip.tsx";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { ToggleSwitch } from "../../ui/ToggleSwitch.tsx";

const itemLabels: Record<RepairKey, MessageKey> = {
  connection: "secnet.itemConnection",
  systemProxy: "secnet.itemProxy",
  dns: "secnet.itemDns",
};

const statusLabels: Record<RepairStatus, MessageKey> = {
  checking: "secnet.statusChecking",
  ok: "secnet.statusOk",
  problem: "secnet.statusProblem",
  fixing: "secnet.statusFixing",
  pending: "secnet.statusPending",
  unresolved: "secnet.statusUnresolved",
  fixed: "secnet.statusFixed",
  failed: "secnet.statusFailed",
  off: "secnet.statusOff",
  unknown: "secnet.statusUnknown",
};

const statusColors: Record<RepairStatus, string> = {
  ok: "text-success",
  fixed: "text-success",
  problem: "text-danger",
  failed: "text-danger",
  unresolved: "text-danger",
  checking: "text-muted-foreground",
  fixing: "text-muted-foreground",
  pending: "text-muted-foreground",
  off: "text-foreground",
  unknown: "text-foreground",
};

const remotes = { cloudflare: "Cloudflare DoH", google: "Google DoH", quad9: "Quad9 DoH" } as const;

/** Asks, then switches how traffic is taken over. */
export async function changeConnectionMode(value: ConnectionMode) {
  const previous = connectionMode();
  if (busy() || value === previous) return;
  const approved = await confirm({
    title: "confirmation.proxyTitle",
    body: "confirmation.proxyBody",
    confirmLabel: "confirmation.continue",
  });
  if (approved && !busy() && connectionMode() === previous) await setConnectionMode(value);
}

function Row(props: { icon: IconName; label: string; help: string; children: JSX.Element }) {
  return (
    <View class="flex-row items-center justify-between gap-5 border-t border-line py-3.5">
      <View class="min-w-0 shrink flex-row items-center">
        <Icon name={props.icon} class="mr-2.5 size-[17px] shrink-0 tint-muted-foreground" />
        <Text class="shrink text-body font-semibold text-foreground">{props.label}</Text>
        <HelpTip text={props.help} />
      </View>
      {props.children}
    </View>
  );
}

const ScopeNote = (props: { text: string }) => (
  <Text class="my-2 text-caption leading-[1.65] text-muted-foreground">{props.text}</Text>
);

export function SecurityCard(props: { repair: NetworkRepairState; onRepair: () => void; modeBusy: boolean }) {
  const tun = () => networkSettings()?.tun;
  const locked = () => busy() || connected() || !networkLoaded();
  return (
    <View accessibilityLabel={t("secnet.title")}>
      <View class="flex-row items-center gap-[13px] pb-2">
        <View class="h-8 w-10 shrink-0 items-center justify-center rounded-card bg-primary/13">
          <Icon name="shieldCheck" class="size-[22px] tint-primary" />
        </View>
        <View class="min-w-0 flex-1">
          <Text class="text-title font-semibold text-foreground" role="header">
            {t("secnet.title")}
          </Text>
          <Text class="mt-1 text-body leading-[1.5] text-muted-foreground">{t("secnet.subtitle")}</Text>
        </View>
      </View>
      <View class="gap-2.5 pb-4 pt-3.5">
        <Text class="text-body text-foreground">{t("common.proxyHandling")}</Text>
        <SegmentedControl
          full
          value={connectionMode()}
          label={t("common.proxyHandling")}
          disabled={busy() || props.modeBusy}
          options={[
            { value: "system", label: t("common.systemProxy") },
            { value: "tun", label: "TUN" },
            { value: "manual", label: t("settings.manualProxy") },
          ]}
          onChange={value => void changeConnectionMode(value as ConnectionMode)}
        />
      </View>
      <ScopeNote text={t(connectionMode() === "tun" ? "check.tunScope" : "check.proxyScope")} />
      <If
        when={connectionMode() === "tun" && tun()}
        else={
          <View class="my-2 flex-row items-center gap-[7px]">
            <Icon name="shieldAlert" class="size-3.5 shrink-0 tint-muted-foreground" />
            <Text class="min-w-0 flex-1 text-caption leading-[1.65] text-muted-foreground">
              {t("secnet.killSwitchTunOnly")}
            </Text>
          </View>
        }
      >
        <Row icon="networkNodes" label={t("settings.tunIpv6")} help={t("settings.tunIpv6Help")}>
          <ToggleSwitch
            checked={tun()!.ipv6}
            label={t("settings.tunIpv6")}
            disabled={locked()}
            onChange={ipv6 => void setTunProtection({ ipv6 })}
          />
        </Row>
        <Row icon="power" label={t("secnet.killSwitch")} help={t("secnet.killSwitchHint")}>
          <ToggleSwitch
            checked={tun()!.killSwitch}
            label={t("secnet.killSwitch")}
            disabled={locked()}
            onChange={killSwitch => void setTunProtection({ killSwitch })}
          />
        </Row>
        <If when={connected() && tun()!.killSwitch}>
          <View role="status" class="mt-2.5 flex-row items-center gap-[7px]">
            <Icon
              name={guardArmed() ? "shieldCheck" : "shieldAlert"}
              class={`size-[15px] shrink-0 ${guardArmed() ? "tint-success" : "tint-danger"}`}
            />
            <Text class={`text-body font-medium leading-[1.5] ${guardArmed() ? "text-success" : "text-danger"}`}>
              {t(guardArmed() ? "secnet.killSwitchActive" : "secnet.killSwitchInactive")}
            </Text>
          </View>
        </If>
        <If when={connected()}>
          <ScopeNote text={t("settings.disconnectToChangeNetworkSettings")} />
        </If>
        <View class="flex-row flex-wrap items-center gap-x-3 gap-y-2 py-3">
          <Text class="text-caption text-muted-foreground">{t("check.dnsConfiguration")}</Text>
          <Text class="text-caption font-medium text-foreground">
            {`${tun()!.dnsDomestic === "dnspod" ? "DNSPod DoH" : "AliDNS DoH"} · ${tun()!.dnsMode === "fakeip" ? t("settings.dnsFakeip") : remotes[tun()!.dnsRemote]}`}
          </Text>
          <If when={tun()!.routeExclude.length}>
            <Text class="text-caption text-muted-foreground">
              {t("check.routeExceptions", { count: tun()!.routeExclude.length })}
            </Text>
          </If>
          <Button class="ml-auto" label={t("settings.dnsSettings")} onPress={() => openTab("settings")} />
        </View>
      </If>
      <If when={networkError()}>
        <Text role="alert" class="text-body text-danger">
          {tx(networkError())}
        </Text>
      </If>
      <Row icon="wrench" label={t("secnet.repair")} help={t("secnet.repairHint")}>
        <Button class="h-[34px] shrink-0 px-[18px]" label={t("secnet.repairOpen")} onPress={props.onRepair} />
      </Row>
    </View>
  );
}

export function RepairDialog(props: { open: boolean; repair: NetworkRepairState; onClose: () => void }) {
  const repair = props.repair;
  const idle = () => !repair.busy() && !repair.detecting() && !busy();
  const healthy = () => REPAIR_KEYS.every(key => ["ok", "fixed", "off"].includes(repair.checks()[key]));
  const failures = () => REPAIR_KEYS.filter(key => repair.details()[key]);
  const width = () => Math.min(420, windowSize().width - 48);
  return (
    <Dialog
      open={props.open}
      animation="none"
      autoFocus={false}
      accessibilityLabel={t("secnet.repairTitle")}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      backdropClass="bg-overlay"
      class="m-auto rounded-card border border-line bg-background px-[22px] py-5"
      style={{ width: width() }}
    >
      <Text class="mb-2.5 text-title font-semibold text-foreground" role="header">
        {t("secnet.repairTitle")}
      </Text>
      <Text class="text-body leading-[1.6] text-muted-foreground">{t("secnet.repairDesc")}</Text>
      <View class="mt-4">
        <Each of={REPAIR_KEYS}>
          {(key, index) => {
            const status = () => repair.checks()[key()];
            return (
              <View class={`flex-row items-center gap-3 py-[11px] ${index() ? "border-t border-line" : ""}`}>
                <Text class="min-w-0 flex-1 text-body text-foreground">{t(itemLabels[key()])}</Text>
                <Text class={`shrink-0 text-body font-medium ${statusColors[status()]}`}>
                  {t(statusLabels[status()])}
                </Text>
                <If when={!["checking", "pending", "fixing"].includes(status())}>
                  <Button
                    class="h-[30px] shrink-0 px-3.5"
                    label={t("secnet.fix")}
                    disabled={!idle()}
                    onPress={() => void repair.run([key()])}
                  />
                </If>
              </View>
            );
          }}
        </Each>
      </View>
      <If when={repair.error()}>
        <Text role="alert" class="text-body text-danger">
          {tx(repair.error())}
        </Text>
      </If>
      <Each of={failures()} key={(key: RepairKey) => key}>
        {key => (
          <Text role="alert" class="text-body text-danger">
            {`${t(itemLabels[key()])}: ${tx(repair.details()[key()]!)}`}
          </Text>
        )}
      </Each>
      <If when={!repair.detecting() && healthy()}>
        <Text class="mt-3 text-body font-medium text-success">{t("secnet.repairNoIssue")}</Text>
      </If>
      <View class="mt-5 flex-row justify-end gap-2.5">
        <Button label={t("secnet.repairRecheck")} disabled={!idle()} onPress={() => void repair.detect()} />
        <Button label={t("common.close")} onPress={props.onClose} />
        <Button
          variant="primary"
          icon="crosshair"
          label={t("secnet.repairRun")}
          disabled={!idle()}
          onPress={() => void repair.run(REPAIR_KEYS)}
        />
      </View>
    </Dialog>
  );
}
