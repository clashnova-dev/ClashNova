// components/TrafficCard.vue: the live rates, a chart of the last minute and the session totals.
import { Canvas, cleanup, effect, lifecycle, signal, Text, token, untracked, View } from "nsh";
import { formatBytes } from "../../../src/lib/bytes.ts";
import { trafficWindow } from "../../../src/lib/traffic-window.ts";
import { t } from "../i18n.ts";
import { system } from "../native.ts";
import { connected } from "../stores/core.ts";
import { Icon } from "../ui/Icon.tsx";

// The chart is laid out in the units of the Vue shell's 360 × 72 drawing and stretched to fit.
const RATE_WINDOW = 60;
const CHART_W = 360;
const CHART_H = 72;
const TOP = 4;
const BOTTOM = CHART_H - 1;

/** Newer calls win if the replies are reordered, across mounts of this card. */
let ticket = 0;

function rate(value: number) {
  if (value < 1024) return { value: String(Math.round(value)), unit: "B/s" };
  if (value < 1024 ** 2) return { value: (value / 1024).toFixed(value < 10240 ? 1 : 0), unit: "KB/s" };
  return { value: (value / 1024 ** 2).toFixed(1), unit: "MB/s" };
}

function Rate(props: { label: string; value: number; name: string; icon: "arrowDown" | "arrowUp"; tint: string }) {
  return (
    <View role="group" accessibilityLabel={props.label} class="min-w-0 flex-1">
      <View class="flex-row items-baseline gap-[5px]">
        <Text class="text-[28px] font-bold leading-[34px] tracking-[-0.02em] tabular-nums text-foreground">
          {rate(props.value).value}
        </Text>
        <Text class="text-body font-semibold text-muted-foreground">{rate(props.value).unit}</Text>
      </View>
      <View class="flex-row items-center gap-1">
        <Icon name={props.icon} class={`size-[13px] ${props.tint}`} />
        <Text class="text-caption text-muted-foreground">{props.name}</Text>
      </View>
    </View>
  );
}

export function TrafficCard() {
  const live = signal({ down: 0, up: 0, downTotal: 0, upTotal: 0 });
  const history = signal<{ down: number; up: number }[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;

  // A rate shows only while connected, whatever the last sample said.
  const shownRate = (key: "down" | "up") => (connected() ? live()[key] : 0);

  async function sample(current: number) {
    try {
      const snapshot = await system.traffic();
      if (current !== run) return;
      const running = connected() && snapshot.running;
      live.set({
        down: running ? snapshot.downloadSpeed : 0,
        up: running ? snapshot.uploadSpeed : 0,
        downTotal: snapshot.downloadTotal,
        upTotal: snapshot.uploadTotal,
      });
      history.set(trafficWindow(running ? snapshot.history : []));
    } catch {
      // A failed read must not leave an old rate frozen on screen.
      if (current === run) {
        live.set({ ...untracked(live), down: 0, up: 0 });
        history.set([]);
      }
    }
    if (current === run) timer = setTimeout(() => void sample(current), 1000);
  }

  // Sampled only while the window is on screen.
  effect(() => {
    const shown = lifecycle() !== "background";
    const current = ++run;
    clearTimeout(timer);
    void system.watchConnections("summary", shown, ++ticket).catch(() => {});
    if (shown) void sample(current);
  });
  cleanup(() => {
    run++;
    clearTimeout(timer);
    void system.watchConnections("summary", false, ++ticket).catch(() => {});
  });

  function draw(cx: any, size: { width: number; height: number }) {
    const points = connected() ? history() : [];
    // Missing seconds stay empty instead of compressing time across gaps.
    const samples = Array.from({ length: RATE_WINDOW }, (_, i) => {
      const index = i - (RATE_WINDOW - points.length);
      return index >= 0 ? points[index] : { down: 0, up: 0 };
    });
    const max = Math.max(...samples.flatMap(item => [item.down, item.up]), 1);
    const x = (index: number) => (index * size.width) / (RATE_WINDOW - 1);
    const y = (vertical: number) => (vertical * size.height) / CHART_H;
    const height = BOTTOM - TOP;
    cx.lineWidth = 1;
    cx.strokeStyle = token("line");
    for (const ratio of [0.5, 1]) {
      cx.beginPath();
      cx.moveTo(0, y(TOP + height * (1 - ratio)));
      cx.lineTo(size.width, y(TOP + height * (1 - ratio)));
      cx.stroke();
    }
    cx.lineWidth = 1.5;
    cx.lineJoin = "round";
    cx.lineCap = "round";
    for (const key of ["up", "down"] as const) {
      cx.strokeStyle = token(key === "up" ? "upload" : "download");
      cx.beginPath();
      samples.forEach((item, index) => {
        const vertical = y(TOP + height - (item[key] / max) * height);
        if (index === 0) cx.moveTo(x(index), vertical);
        else cx.lineTo(x(index), vertical);
      });
      cx.stroke();
    }
  }

  return (
    <View role="region" accessibilityLabel={t("overview.liveRates")} class="min-h-0 min-w-0 flex-1">
      <Text class="text-title font-[650] text-foreground" role="header">
        {t("overview.liveRates")}
      </Text>
      <View class="mt-1.5 flex-row gap-[18px]">
        <Rate
          label={t("overview.downloadRate")}
          name={t("common.download")}
          value={shownRate("down")}
          icon="arrowDown"
          tint="tint-download"
        />
        <Rate
          label={t("overview.uploadRate")}
          name={t("overview.upload")}
          value={shownRate("up")}
          icon="arrowUp"
          tint="tint-upload"
        />
      </View>
      <View class="mb-1.5 mt-2 min-h-11 flex-1">
        <Canvas draw={draw} class="size-full" accessibilityLabel={t("overview.liveRates")} />
      </View>
      <View class="flex-row justify-between gap-3">
        <Text class="min-w-0 shrink truncate text-caption leading-4 tabular-nums text-muted-foreground">
          {t("overview.sessionTraffic", { down: formatBytes(live().downTotal), up: formatBytes(live().upTotal) })}
        </Text>
        <Text class="shrink-0 text-caption leading-4 text-muted-foreground">{t("overview.lastSixtySeconds")}</Text>
      </View>
    </View>
  );
}
