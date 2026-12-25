// The connectivity check card of pages/network-check: reachability, the three leak rows and the
// links for testing in a real browser.
import { openUrl, Text, View } from "nsh";
import { BROWSERLEAKS_BASE } from "../../../../src/constants/domains.ts";
import type { MessageKey } from "../../../../src/i18n/index.ts";
import type { PrivacyTone } from "../../../../src/lib/privacy-check.ts";
import type { HealthCheckState, Reading } from "../../hooks/useHealthCheck.ts";
import { t, tx } from "../../i18n.ts";
import { busy, connected, connectionMode } from "../../stores/core.ts";
import { notify } from "../../stores/notice.ts";
import { Button } from "../../ui/Button.tsx";
import { HelpTip } from "../../ui/HelpTip.tsx";
import { Icon, type IconName } from "../../ui/Icon.tsx";

const figureColors: Record<PrivacyTone, string> = {
  ok: "text-success",
  bad: "text-danger",
  warn: "text-foreground",
  idle: "text-foreground",
};

const pillColors: Record<PrivacyTone, { box: string; text: string }> = {
  ok: { box: "bg-success-bg", text: "text-success" },
  warn: { box: "bg-warn-bg", text: "text-warn" },
  bad: { box: "bg-danger-bg", text: "text-danger" },
  idle: { box: "bg-pill-bg", text: "text-pill-text" },
};

const leaks = [
  { key: "dnsLeak", label: "check.dnsLeak", hint: "check.dnsLeakHint" },
  { key: "ipv6Leak", label: "check.ipv6Leak", hint: "check.ipv6LeakHint" },
  { key: "webrtcLeak", label: "check.webrtcLeak", hint: "check.webrtcLeakHint" },
] as const;

const browserChecks = [
  { kind: "dns", label: "DNS" },
  { kind: "webrtc", label: "WebRTC" },
  { kind: "ip", label: "IP / IPv6" },
];

const openBrowserCheck = (kind: string) =>
  void openUrl(BROWSERLEAKS_BASE + kind).then(
    result => !result.opened && notify("native.openFailed", "error"),
    error => notify(String(error), "error")
  );

function Figure(props: { icon: IconName; label: MessageKey; reading: Reading }) {
  return (
    <View class="min-w-0">
      <View class="flex-row items-center gap-2">
        <Icon name={props.icon} class="size-4 shrink-0 tint-muted-foreground" />
        <Text class="text-body text-muted-foreground">{t(props.label)}</Text>
      </View>
      <Text class={`mt-1 text-title font-semibold tabular-nums ${figureColors[props.reading.tone]}`}>
        {tx(props.reading.text)}
      </Text>
    </View>
  );
}

export function HealthCard(props: {
  check: HealthCheckState;
  testing: boolean;
  protecting: boolean;
  onSpeedTest: () => void;
  onProtect: () => void;
}) {
  const check = props.check;
  const running = () => check.status() === "running";
  const readings = () => check.readings();
  return (
    <View accessibilityLabel={t("nav.networkCheck")} class="border-t border-line pt-5">
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-row items-center">
          <Text class="text-body font-semibold text-foreground" role="header">
            {t("check.health")}
          </Text>
          <HelpTip text={t("check.healthHint")} />
        </View>
        <View class="shrink-0 flex-row items-center gap-2">
          <Button
            class="gap-1.5 px-4"
            icon="gauge"
            label={t("check.speedTest")}
            disabled={props.testing}
            onPress={props.onSpeedTest}
          />
          <Button
            variant="primary"
            class="px-4"
            icon="crosshair"
            label={running() ? t("check.running") : check.ran() ? t("check.again") : t("check.start")}
            disabled={running() || busy() || props.testing}
            onPress={() => void check.run()}
          />
        </View>
      </View>
      <View class="mt-3.5 grid grid-cols-2 gap-x-7 gap-y-4">
        <Figure icon="wifi" label="check.local" reading={readings().local} />
        <Figure icon="circleCheck" label="check.proxy" reading={readings().proxy} />
        <Figure icon="globe" label="check.dns" reading={readings().dns} />
        <Figure icon="crosshair" label="check.exitIp" reading={readings().exit} />
      </View>
      <View class="mb-[18px] mt-[22px] h-px bg-line" />
      <Text class="text-body font-semibold text-foreground" role="header">
        {t("check.privacy")}
      </Text>
      <Each of={leaks}>
        {leak => {
          const reading = () => readings()[leak().key];
          return (
            <View class="flex-row items-center justify-between gap-4 py-2.5">
              <View class="flex-row items-center">
                <Text class="text-body text-foreground">{t(leak().label)}</Text>
                <HelpTip text={t(leak().hint)} />
              </View>
              <View class={`max-w-[46%] rounded-full px-[9px] py-0.5 ${pillColors[reading().tone].box}`}>
                <Text
                  class={`text-right text-body font-semibold leading-[18px] tabular-nums ${pillColors[reading().tone].text}`}
                >
                  {tx(reading().text)}
                </Text>
              </View>
            </View>
          );
        }}
      </Each>
      <If when={check.ran() && connected() && connectionMode() !== "tun"}>
        <View class="mt-3 flex-row items-center gap-3 border-t border-line pt-3">
          <Text class="min-w-0 flex-1 text-caption leading-[1.5] text-muted-foreground">
            {t("check.privacyRepairHint")}
          </Text>
          <Button
            class="shrink-0"
            label={t("check.privacyRepair")}
            disabled={busy() || props.protecting || running()}
            onPress={props.onProtect}
          />
        </View>
      </If>
      <Text class="my-2 text-caption leading-[1.65] text-muted-foreground">{t("check.nativeScope")}</Text>
      <View
        role="group"
        accessibilityLabel={t("check.browserChecks")}
        class="flex-row flex-wrap items-center gap-2 border-t border-line pt-3"
      >
        <Text class="text-caption text-muted-foreground">{t("check.browserChecks")}</Text>
        <Each of={browserChecks}>
          {item => (
            <Button
              small
              class="gap-1.5 px-2.5"
              icon="externalLink"
              iconClass="size-[13px]"
              label={item().label}
              onPress={() => openBrowserCheck(item().kind)}
            />
          )}
        </Each>
      </View>
      <If when={check.checkedAt()}>
        <Text class="mt-3 text-caption tabular-nums text-muted-foreground">
          {t("check.checkedAt", { time: check.checkedAt() })}
        </Text>
      </If>
      <If when={check.error()}>
        <Text role="alert" class="text-body text-danger">
          {tx(check.error())}
        </Text>
      </If>
    </View>
  );
}
