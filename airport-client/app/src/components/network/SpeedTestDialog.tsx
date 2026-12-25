// components/SpeedTestDialog.vue: first what a test costs in traffic, then the dial and the figures.
import { signal, Text, View, windowSize, effect, untracked } from "nsh";
import { Button as Press, Dialog } from "nsh/base";
import { t, tx } from "../../i18n.ts";
import { selectedNodeName } from "../../stores/nodes.ts";
import {
  cancelSpeedTest,
  speedError,
  speedPing,
  speedProgressMbps,
  speedResult,
  speedTesting,
  speedUpProgressMbps,
  speedUpResult,
  testSpeed,
} from "../../stores/probe.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { SpeedGauge } from "./SpeedGauge.tsx";

// A test runs for about ten seconds, so it costs about the rate times ten.
const costs = [
  { speed: "100 Mbps", cost: "125 MB" },
  { speed: "300 Mbps", cost: "375 MB" },
  { speed: "500 Mbps", cost: "625 MB" },
  { speed: "1 Gbps", cost: "1.25 GB" },
];

const rate = (value: number) => (value >= 100 ? String(Math.round(value)) : value.toFixed(2));
const live = (value: number) => (value > 0 ? value.toFixed(1) : "–");

function Stat(props: { icon: IconName; label: string; value: string; unit: string; class: string }) {
  return (
    <View class="min-w-0 flex-1 items-center gap-1 rounded-field bg-surface px-1 py-2.5">
      <View class="flex-row items-center gap-1">
        <Icon name={props.icon} class="size-3.5 tint-muted-foreground" />
        <Text class="text-caption text-muted-foreground">{props.label}</Text>
      </View>
      <View class="flex-row items-baseline">
        <Text class={`text-heading font-[650] tabular-nums ${props.class}`}>{props.value}</Text>
        <Text class="ml-[3px] text-caption font-medium text-muted-foreground">{props.unit}</Text>
      </View>
    </View>
  );
}

export function SpeedTestDialog(props: { open: boolean; nodeId: string | undefined; onClose: () => void }) {
  // Each opening starts at the warning again.
  const armed = signal(false);
  effect(() => {
    if (props.open) untracked(() => armed.set(false));
  });
  const width = () => Math.min(360, windowSize().width - 32);
  const node = () => props.nodeId ?? "";

  // Live while testing (the download, then the upload); the download's average afterwards.
  const gauge = () =>
    speedTesting() ? (speedResult() ? speedUpProgressMbps() : speedProgressMbps()) : (speedResult()?.mbps ?? 0);
  const download = () => (speedResult() ? rate(speedResult()!.mbps) : speedTesting() ? live(speedProgressMbps()) : "–");
  const upload = () =>
    speedUpResult() ? rate(speedUpResult()!.mbps) : speedTesting() && speedResult() ? live(speedUpProgressMbps()) : "–";
  const hint = () =>
    speedTesting() ? t(speedResult() ? "speed.testingUpload" : "speed.testingDownload") : t("speed.hint");
  const start = () =>
    t(speedTesting() ? "speed.testing" : speedResult() || speedError() ? "speed.retest" : "speed.start");

  const close = () => {
    cancelSpeedTest();
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      animation="none"
      autoFocus={false}
      accessibilityLabel={t("speed.title")}
      onOpenChange={event => {
        if (!event.open) close();
      }}
      backdropClass="bg-overlay"
      class="m-auto rounded-card bg-background p-[22px] shadow-hover dark:shadow-hover-dark"
      style={{ width: width() }}
    >
      <View class="flex-row items-center gap-2.5">
        <View class="size-9 shrink-0 items-center justify-center rounded-field bg-selected">
          <Icon name="gauge" class="size-5 tint-accent-text" />
        </View>
        <Text class="min-w-0 flex-1 text-title font-semibold text-foreground" role="header">
          {t("speed.title")}
        </Text>
        <Press
          accessibilityLabel={t("common.close")}
          onPress={close}
          class="group size-[30px] shrink-0 items-center justify-center rounded-field hover:bg-selected focus-visible:outline-3 focus-visible:outline-ring"
        >
          <Icon name="close" class="size-[18px] tint-muted-foreground group-hover:tint-foreground" />
        </Press>
      </View>
      <Text class="mb-1 mt-2.5 truncate text-center text-body text-muted-foreground">
        {t("unlock.currentNode", { name: selectedNodeName() })}
      </Text>
      <If
        when={armed()}
        else={
          <View>
            <View class="mt-2 flex-row items-start gap-[9px] rounded-field bg-warn-bg px-[13px] py-[11px]">
              <Icon name="shieldAlert" class="mt-px size-[18px] shrink-0 tint-warn" />
              <Text class="min-w-0 flex-1 text-body leading-[1.55] text-warn">{t("speed.warn")}</Text>
            </View>
            <View class="mt-3">
              <View class="flex-row border-b border-border">
                <Text class="flex-1 px-2.5 py-2 text-body font-[550] text-muted-foreground">{t("speed.colSpeed")}</Text>
                <Text class="flex-1 px-2.5 py-2 text-right text-body font-[550] text-strong">{t("speed.colCost")}</Text>
              </View>
              <Each of={costs}>
                {(row, index) => (
                  <View class={`flex-row ${index() < costs.length - 1 ? "border-b border-border" : ""}`}>
                    <Text class="flex-1 px-2.5 py-2 text-body tabular-nums text-foreground">{row().speed}</Text>
                    <Text class="flex-1 px-2.5 py-2 text-right text-body tabular-nums text-strong">{row().cost}</Text>
                  </View>
                )}
              </Each>
            </View>
            <View class="mt-4 flex-row gap-2.5">
              <Button
                variant="primary"
                class="flex-[2]"
                icon="gauge"
                iconClass="size-[15px]"
                label={t("speed.start")}
                onPress={() => {
                  armed.set(true);
                  void testSpeed(node());
                }}
              />
              <Button class="flex-1" label={t("common.close")} onPress={close} />
            </View>
          </View>
        }
      >
        <SpeedGauge value={gauge()} width={width() - 44} />
        <View class="mt-1 flex-row gap-2">
          <Stat
            icon="zap"
            label={t("speed.ping")}
            value={speedPing() == null ? "–" : String(speedPing())}
            unit="ms"
            class="text-foreground"
          />
          <Stat icon="arrowDown" label={t("speed.download")} value={download()} unit="Mbps" class="text-accent-text" />
          <Stat
            icon="arrowUp"
            label={t("speed.upload")}
            value={upload()}
            unit="Mbps"
            class={
              !speedUpResult() && !(speedTesting() && speedResult()) ? "text-muted-foreground" : "text-accent-text"
            }
          />
        </View>
        <If
          when={speedError()}
          else={<Text class="mt-3.5 text-center text-caption leading-[1.6] text-muted-foreground">{hint()}</Text>}
        >
          <Text role="alert" class="mt-3.5 text-center text-caption leading-[1.6] text-danger">
            {tx(speedError())}
          </Text>
        </If>
        <View class="mt-4 flex-row gap-2.5">
          <Button
            variant="primary"
            class="flex-[2]"
            icon="gauge"
            iconClass="size-[15px]"
            label={start()}
            disabled={speedTesting()}
            onPress={() => void testSpeed(node())}
          />
          <Button class="flex-1" label={t("common.close")} onPress={close} />
        </View>
      </If>
    </Dialog>
  );
}
