// pages/overview/index.vue and index.scss: the connection, the node in use, the three mode
// switches, live rates, the subscription's usage and the exit address.
import { Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import { formatBytes } from "../../../src/lib/bytes.ts";
import { AUTOMATIC_NODE_ID } from "../../../src/lib/automatic-selection.ts";
import { usedTraffic } from "../../../src/lib/subscription-info.ts";
import { ExitInfo } from "../components/ExitInfo.tsx";
import { TrafficCard } from "../components/TrafficCard.tsx";
import { locale, t, tx } from "../i18n.ts";
import {
  connectionDuration,
  phaseTone,
  setConnectionMode,
  setRouteMode,
  statusLabel,
  commitChain,
  toggle,
} from "../stores/connection.ts";
import {
  busy,
  cancelRequested,
  connected,
  connectionAction,
  connectionMode,
  connectionProgress,
  guardBlocking,
  phase,
} from "../stores/core.ts";
import { openTab } from "../stores/navigation.ts";
import {
  automaticSelection,
  chain,
  chainActive,
  chainGroups,
  chainSummary,
  nodes,
  rawProfile,
  selectedLatencyText,
  selectedLatencyTone,
  selectedNode,
  selectedNodeName,
  selectedRegionLabel,
} from "../stores/nodes.ts";
import { routeMode } from "../stores/preferences.ts";
import { activeProfile } from "../stores/subscriptions.ts";
import { Icon } from "../ui/Icon.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { tip } from "../ui/tip.tsx";

const pending = () =>
  connectionAction() !== null || ["PREPARING", "CONNECTING", "RECONNECTING", "DISCONNECTING"].includes(phase());
const heading = () =>
  connectionAction() === "disconnect"
    ? t("status.disconnecting")
    : pending()
      ? t(phase() === "RECONNECTING" ? "status.reconnecting" : "status.connecting")
      : t(statusLabel());
const hint = () =>
  pending()
    ? tx(connectionProgress() || (connectionAction() === "disconnect" ? "status.disconnecting" : "startup.preparing"))
    : connected()
      ? t("overview.usingNode", { node: chainActive() ? chainSummary() : selectedNodeName() })
      : rawProfile()
        ? t("overview.clickToConnect")
        : t("overview.addASubscriptionFirst");
// A connect in flight keeps the button live as "cancel".
const cancellable = () => connectionAction() === "connect" && !cancelRequested();
const toggleDisabled = () =>
  !cancellable() &&
  (busy() || ["PREPARING", "CONNECTING", "DISCONNECTING"].includes(phase()) || !rawProfile() || !selectedNode());

const profileName = () => activeProfile()?.name ?? "";

function LinkButton(props: { label: string; class: string; onPress: () => void }) {
  return (
    <Press
      onPress={() => props.onPress()}
      class="group flex-row items-center gap-[5px] focus-visible:outline-3 focus-visible:outline-ring"
    >
      <Text class={`${props.class} text-accent-text group-hover:underline`}>{props.label}</Text>
      <Icon name="arrowRight" class="size-[15px] tint-accent-text" />
    </Press>
  );
}

function Hero() {
  const dot = () =>
    ({ good: "bg-success-indicator", fair: "bg-warning-indicator", bad: "bg-error-indicator", idle: "bg-switch-off" })[
      phaseTone()
    ];
  const lit = () => pending() || connected();
  return (
    <View
      role="region"
      accessibilityLabel={t("common.connectionStatus")}
      class="flex-row items-center justify-between gap-6"
    >
      <View class="min-w-0 items-start">
        <Text
          class="max-w-full truncate text-[32px] font-bold leading-10 tracking-[-0.02em] text-foreground"
          role="header"
        >
          {heading()}
        </Text>
        <Text role="status" class="mt-0.5 max-w-full truncate text-body text-muted-foreground">
          {hint()}
        </Text>
        <View class="mt-3.5 flex-row flex-wrap items-center gap-x-5 gap-y-2">
          <Press
            disabled={toggleDisabled()}
            busy={pending()}
            onPress={() => void toggle()}
            class={`h-9 min-w-32 flex-row items-center justify-center gap-2 rounded-full bg-primary px-6 enabled:hover:bg-primary-hover focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-ring ${pending() ? "" : "disabled:opacity-50"}`}
          >
            <If when={pending()}>
              <Spinner class="size-4 tint-primary-foreground" />
            </If>
            <Text class="text-title font-semibold text-primary-foreground">
              {cancellable()
                ? t("status.cancelConnect")
                : pending()
                  ? heading()
                  : connected()
                    ? t("overview.disconnect")
                    : t("overview.connect")}
            </Text>
          </Press>
          <LinkButton class="text-title" label={t("overview.switchNode")} onPress={() => openTab("nodes")} />
        </View>
      </View>
      {/* A pointer shortcut; the labelled button above is the one for keyboard and screen readers. */}
      <Press
        disabled={toggleDisabled()}
        focusable={false}
        accessibilityElementsHidden
        onPress={() => void toggle()}
        class="group mr-6 size-[120px] shrink-0 items-center justify-center rounded-full bg-surface"
      >
        <View class="absolute inset-[11px] rounded-full border border-line" />
        <View
          class={`size-[70px] items-center justify-center rounded-full border ${lit() ? "border-transparent bg-primary" : "border-border bg-background"}`}
        >
          <If
            when={pending()}
            else={
              <Icon
                name="power"
                class={`size-[30px] ${lit() ? "tint-primary-foreground" : "tint-muted-foreground group-hover:tint-accent-text"}`}
              />
            }
          >
            <Spinner class="size-[30px] tint-primary-foreground" />
          </If>
        </View>
        <View class={`absolute bottom-3.5 right-3.5 size-3 rounded-full border-2 border-surface ${dot()}`} />
      </Press>
    </View>
  );
}

function NodeStat(props: { label: string; value: string; tone: string }) {
  return (
    <View class="min-w-28 shrink-0">
      <Text class="text-caption text-muted-foreground">{props.label}</Text>
      <Text class={`text-brand leading-[26px] tabular-nums ${props.value ? props.tone : "text-muted-foreground"}`}>
        {props.value || "—"}
      </Text>
    </View>
  );
}

function CurrentNode() {
  const name = () => (chainActive() ? chainSummary() : selectedNodeName());
  // Protocol (or chain mode), then the subscription it comes from.
  const meta = () => {
    const protocol = nodes().find(node => node.id === selectedNode())?.protocol;
    return [
      chainActive()
        ? t("overview.chainMode")
        : selectedNode() === AUTOMATIC_NODE_ID
          ? t("nodes.automatic")
          : protocol
            ? tx(protocol)
            : "",
      profileName(),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const latencyColor = () =>
    ({ good: "text-success", fair: "text-warn", bad: "text-danger", idle: "text-foreground" })[selectedLatencyTone()];
  return (
    <Press
      accessibilityLabel={t("overview.currentNode")}
      onPress={() => openTab("nodes")}
      class="min-h-[76px] w-full flex-row items-center gap-3.5 rounded-card bg-surface px-5 py-3.5 hover:bg-hover focus-visible:outline-3 focus-visible:outline-ring"
    >
      <View class="size-11 shrink-0 items-center justify-center rounded-full bg-nav-on">
        <Text class="text-body font-bold tracking-[0.02em] text-accent-text">{selectedRegionLabel()}</Text>
      </View>
      <View class="min-w-0 flex-1 gap-px">
        <Text class="truncate text-heading font-semibold text-foreground" tooltip={tip(name())}>
          {name()}
        </Text>
        <Text class="truncate text-body text-muted-foreground" tooltip={tip(meta())}>
          {meta()}
        </Text>
      </View>
      <NodeStat
        label={t("overview.nodeLatency")}
        value={selectedLatencyText()}
        tone={`font-semibold ${latencyColor()}`}
      />
      <NodeStat label={t("overview.connectedFor")} value={connectionDuration()} tone="font-[650] text-foreground" />
      <Icon name="chevronRight" class="size-[18px] shrink-0 tint-muted-foreground" />
    </Press>
  );
}

function Field(props: { label: string; children: any }) {
  return (
    <View class="min-w-0 shrink-0 grow items-start gap-1.5">
      <Text class="text-caption text-muted-foreground">{props.label}</Text>
      {props.children}
    </View>
  );
}

function Modes() {
  // Proxy mode: one node, or a chain group saved for this subscription.
  const activeGroup = () =>
    chainGroups().find(
      group => group.nodes.length === chain().length && group.nodes.every((node, i) => node === chain()[i])
    )?.id ?? "";
  const groupOptions = () => [
    ...(activeGroup() ? [] : [{ value: "", label: t("overview.customChain") }]),
    ...chainGroups().map(group => ({ value: group.id, label: group.name })),
  ];
  async function setProxyMode(mode: string) {
    if (busy() || chainActive() === (mode === "chain")) return;
    if (mode === "single") return commitChain([]);
    const group = chainGroups()[0];
    if (group) await commitChain([...group.nodes]);
    else openTab("nodes");
  }
  async function pickChainGroup(id: string) {
    const group = chainGroups().find(item => item.id === id);
    if (group) await commitChain([...group.nodes]);
  }
  return (
    <View class="flex-row flex-wrap gap-x-6 gap-y-3">
      <Field label={t("overview.proxyMode")}>
        <SegmentedControl
          value={chainActive() ? "chain" : "single"}
          label={t("overview.proxyMode")}
          options={[
            { value: "single", label: t("overview.single") },
            { value: "chain", label: t("overview.chainMode") },
          ]}
          disabled={busy()}
          onChange={value => void setProxyMode(value)}
        />
      </Field>
      <Field label={t("overview.handling")}>
        <SegmentedControl
          value={connectionMode()}
          label={t("common.proxyHandling")}
          options={[
            { value: "system", label: t("common.systemProxy") },
            { value: "tun", label: "TUN" },
            { value: "manual", label: t("settings.manualProxy") },
          ]}
          disabled={busy()}
          onChange={value => void setConnectionMode(value as "system" | "tun" | "manual")}
        />
      </Field>
      <Field label={t("overview.routing")}>
        <SegmentedControl
          value={routeMode()}
          label={t("common.routing")}
          options={[
            { value: "rule", label: t("common.rule") },
            { value: "global", label: t("overview.global") },
            { value: "direct", label: t("connections.direct") },
          ]}
          disabled={busy()}
          onChange={value => void setRouteMode(value as "rule" | "global" | "direct")}
        />
      </Field>
      <If when={chainActive() && chainGroups().length}>
        <Field label={t("overview.chainGroup")}>
          <SelectMenu
            class="min-w-40"
            icon="link"
            value={activeGroup()}
            label={t("overview.chainGroup")}
            options={groupOptions()}
            onChange={value => void pickChainGroup(value)}
          />
        </Field>
      </If>
    </View>
  );
}

function Usage() {
  const usage = () => {
    const info = activeProfile()?.usage;
    return info
      ? {
          used: usedTraffic(info),
          total: info.total && info.total > 0 ? info.total : undefined,
          expires: info.expire ? info.expire * 1000 : undefined,
        }
      : undefined;
  };
  const ratio = () => {
    const value = usage();
    return value?.used !== undefined && value.total ? Math.min(100, Math.round((value.used / value.total) * 100)) : 0;
  };
  const remaining = () => {
    const value = usage();
    return value?.used !== undefined && value.total !== undefined
      ? formatBytes(Math.max(0, value.total - value.used))
      : "";
  };
  // Number and unit are styled apart; an unknown allowance shows a dash, never a made-up figure.
  const parts = () => {
    const [value, unit = ""] = remaining() ? remaining().split(" ") : ["—"];
    return { value, unit };
  };
  const plan = () => {
    const expires = usage()?.expires;
    return [
      profileName(),
      expires ? t("overview.expiresOn", { date: new Date(expires).toLocaleDateString(locale()) }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const used = () => {
    const value = usage();
    return value?.used === undefined
      ? ""
      : t("overview.usedOf", {
          used: formatBytes(value.used),
          total: value.total !== undefined ? formatBytes(value.total) : t("common.notProvided"),
        });
  };
  return (
    <View role="region" accessibilityLabel={t("overview.subscriptionUsage")} class="min-w-0 flex-1">
      <View class="flex-row items-center justify-between gap-2.5">
        <Text class="min-w-0 shrink truncate text-title font-[650] text-foreground" role="header">
          {t("overview.subscriptionUsage")}
        </Text>
        <View class="min-h-[22px] shrink-0 justify-center">
          <LinkButton class="text-body" label={t("subscriptions.manage")} onPress={() => openTab("sub")} />
        </View>
      </View>
      <View class="mt-1.5 flex-row items-baseline gap-1.5">
        <Text class="text-[32px] font-bold leading-[38px] tracking-[-0.02em] tabular-nums text-foreground">
          {parts().value}
        </Text>
        <Text class="text-title font-semibold text-muted-foreground">{parts().unit}</Text>
      </View>
      <Text class="pb-3 text-body text-muted-foreground">
        {remaining()
          ? t("overview.remainingTraffic")
          : rawProfile()
            ? t("overview.usageIsManagedByYour")
            : t("overview.noActiveSubscription")}
      </Text>
      {/* The bar and its figures sit on the section's bottom edge, level with the chart's footer. */}
      <View class="flex-1" />
      <ProgressBar value={ratio()} label={t("common.trafficUsage")} />
      <View class="mt-2 min-h-5 flex-row justify-between gap-x-3">
        <Text class="shrink-0 text-body tabular-nums text-muted-foreground">{used()}</Text>
        <Text class="min-w-0 shrink truncate text-body tabular-nums text-muted-foreground" tooltip={tip(plan())}>
          {plan()}
        </Text>
      </View>
    </View>
  );
}

export function Overview() {
  return (
    <View class="flex-1 gap-4">
      <Hero />
      <CurrentNode />
      <Modes />
      {/* Two columns split by hairlines; the chart takes the spare height, up to a limit. */}
      <View class="max-h-[280px] flex-1 flex-row border-t border-line pt-4">
        <View class="min-h-0 min-w-0 flex-1 basis-0 pr-6">
          <TrafficCard />
        </View>
        <View class="min-w-0 flex-1 basis-0 border-l border-line pl-6">
          <Usage />
        </View>
      </View>
      <View class="mt-auto border-t border-line pt-3.5">
        <ExitInfo
          direct={routeMode() === "direct"}
          connected={connected()}
          pending={busy() || pending() || guardBlocking()}
          networkKey={`${connected() ? "proxy" : "direct"}:${selectedNode()}:${automaticSelection()?.tag || ""}:${routeMode()}`}
        />
      </View>
    </View>
  );
}
