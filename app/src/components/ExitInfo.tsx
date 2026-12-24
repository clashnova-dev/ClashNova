// components/ExitInfo.vue: where traffic leaves from, its provider and timezone, in one strip.
import { cleanup, effect, signal, Storage, Text, untracked, View } from "nsh";
import { Button as Press } from "nsh/base";
import {
  cachedExitInfo,
  invalidateExitInfoRequest,
  refreshExitInfo,
  type ExitInfo as Info,
} from "../../../src/lib/exit-info-cache.ts";
import { locale, t, tx } from "../i18n.ts";
import { system } from "../native.ts";
import { Icon } from "../ui/Icon.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { tip } from "../ui/tip.tsx";
import { regionName } from "../regions.ts";

const visibleKey = "ip.visible";
const autoKey = "ip.autoRefresh";

function ToolButton(props: { label: string; disabled: boolean; onPress: () => void; children: any }) {
  return (
    <Press
      accessibilityLabel={props.label}
      tooltip={tip(props.label)}
      disabled={props.disabled}
      onPress={props.onPress}
      class="size-[22px] items-center justify-center rounded-control enabled:hover:bg-hover disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring"
    >
      {props.children}
    </Press>
  );
}

const Label = (props: { text: string }) => (
  <Text class="max-w-full truncate text-caption text-muted-foreground">{props.text}</Text>
);

export function ExitInfo(props: { direct: boolean; connected: boolean; pending: boolean; networkKey: string }) {
  const data = signal<Info | null>(props.pending ? null : cachedExitInfo(props.networkKey));
  const loading = signal(false);
  const error = signal("");
  const visible = signal(false);
  const autoRefresh = signal(false);
  const ready = signal(false);
  let generation = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    clearTimeout(timer);
    if (untracked(autoRefresh) && !stopped && !untracked(() => props.pending)) timer = setTimeout(refresh, 300_000);
  };

  async function refresh() {
    if (stopped || untracked(() => props.pending) || untracked(loading)) return;
    clearTimeout(timer);
    const run = ++generation;
    const key = untracked(() => props.networkKey);
    const viaProxy = untracked(() => props.connected);
    loading.set(true);
    error.set("");
    try {
      const value = await refreshExitInfo(key, async () => {
        const result = await system.exitInfo(viaProxy);
        // A result from the old network must not enter the current path's cache.
        if (run !== generation || result.viaProxy !== viaProxy || key !== untracked(() => props.networkKey))
          throw new Error("native.networkChangedRecheckExit");
        return result;
      });
      if (run === generation && !stopped && value.viaProxy === untracked(() => props.connected)) data.set(value);
    } catch (e) {
      if (run === generation && !stopped) error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (run === generation && !stopped) {
        loading.set(false);
        schedule();
      }
    }
  }

  // A change of path drops what is in flight and asks again.
  let previous = untracked(() => ({ key: props.networkKey, connected: props.connected, pending: props.pending }));
  effect(() => {
    const next = { key: props.networkKey, connected: props.connected, pending: props.pending };
    if (next.key === previous.key && next.connected === previous.connected && next.pending === previous.pending) return;
    const old = previous.key;
    previous = next;
    untracked(() => {
      generation++;
      invalidateExitInfoRequest(old);
      clearTimeout(timer);
      loading.set(false);
      error.set("");
      // Reconnecting is not the user disconnecting, so what is on screen stays.
      if (next.pending) return;
      data.set(cachedExitInfo(next.key) ?? (untracked(data)?.viaProxy === next.connected ? untracked(data) : null));
      void refresh();
    });
  });

  void (async () => {
    const [shown, auto] = await Promise.all([Storage.getItem(visibleKey), Storage.getItem(autoKey)]);
    if (stopped) return;
    visible.set(shown === "true");
    autoRefresh.set(auto !== "false");
    ready.set(true);
    if (untracked(data)) schedule();
    else await refresh();
  })();

  cleanup(() => {
    stopped = true;
    generation++;
    invalidateExitInfoRequest(untracked(() => props.networkKey));
    clearTimeout(timer);
  });

  const country = () => {
    const code = data()?.country;
    return code ? regionName(locale(), code) : "";
  };
  const place = () => {
    const info = data();
    if (!info?.ip) return "—";
    const location = [...new Set([country(), info.geo?.region, info.geo?.city].filter(Boolean))].join(" · ");
    return [location, visible() ? info.ip : "••••••••"].filter(Boolean).join(" · ");
  };
  const detail = () => {
    const info = data();
    if (!info) return undefined;
    const address = visible() && info.ip ? info.ip + " · " : "";
    return `${address}${info.source} · ${new Date(info.checkedAt).toLocaleString(locale())}`;
  };
  const provider = () =>
    [data()?.geo?.isp, data()?.geo?.asn ? `AS${data()!.geo!.asn}` : ""].filter(Boolean).join(" · ");
  // Errors and partial results take the provider's place, so the strip never grows a second row.
  const notice = () => (error() ? tx(error()) : data() && !data()!.geo ? t("exit.exitIpIsAvailableLocation") : "");

  const toggleVisible = () => {
    visible.set(!untracked(visible));
    void Storage.setItem(visibleKey, String(untracked(visible)));
  };
  const toggleAuto = () => {
    autoRefresh.set(!untracked(autoRefresh));
    void Storage.setItem(autoKey, String(untracked(autoRefresh)));
    schedule();
  };

  return (
    <View role="region" accessibilityLabel={t("exit.exitInfo")} class="min-w-0 flex-row items-start gap-6">
      <View class="min-w-0 shrink gap-0.5">
        <Label
          text={t((data()?.viaProxy ?? props.connected) && !props.direct ? "exit.proxyExit" : "exit.directExit")}
        />
        <View class="min-h-[22px] min-w-0 flex-row items-center gap-1">
          <Text
            tooltip={tip(detail())}
            class="shrink truncate text-body font-[650] leading-[22px] tabular-nums text-foreground"
          >
            {place()}
          </Text>
          <ToolButton
            label={t(visible() ? "exit.hideIp" : "exit.showIp")}
            disabled={!data()?.ip || !ready()}
            onPress={toggleVisible}
          >
            <Icon name={visible() ? "eyeOff" : "eye"} class="size-3.5 tint-muted-foreground" />
          </ToolButton>
        </View>
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <Label text={t("exit.provider")} />
        <Text class={`truncate text-body leading-[22px] tabular-nums ${error() ? "text-danger" : "text-foreground"}`}>
          {notice() || provider() || t("common.unknown")}
        </Text>
      </View>
      <View class="shrink-0 items-end gap-0.5">
        <Label text={data()?.geo?.timezone || t("exit.timezone")} />
        <View class="min-h-[22px] flex-row items-center gap-1">
          <ToolButton
            label={t("exit.refreshExitIp")}
            disabled={loading() || props.pending}
            onPress={() => void refresh()}
          >
            <If when={loading() || props.pending} else={<Icon name="refresh" class="size-3.5 tint-muted-foreground" />}>
              <Spinner icon="refresh" class="size-3.5 tint-muted-foreground" />
            </If>
          </ToolButton>
          <Press
            accessibilityLabel={t("exit.autoRefreshIp")}
            accessibilityState={{ pressed: autoRefresh() }}
            tooltip={tip(t("exit.autoRefreshIp"))}
            disabled={!ready()}
            onPress={toggleAuto}
            class="group min-h-[22px] justify-center disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring"
          >
            <Text
              class={`text-body tabular-nums group-hover:underline ${autoRefresh() ? "text-accent-text" : "text-muted-foreground"}`}
            >
              {t("exit.autoRefresh") + (autoRefresh() ? " · 300s" : "")}
            </Text>
          </Press>
        </View>
      </View>
    </View>
  );
}
