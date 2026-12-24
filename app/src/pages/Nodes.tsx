// pages/nodes/index.vue: the toolbar, the two-column grid of nodes and the chain editor.
import { cleanup, effect, List, signal, Text, View, type KeyEvent, type ListRef, type ViewRef } from "nsh";
import { Button as Press, Tooltip } from "nsh/base";
import { AUTOMATIC_NODE_ID } from "../../../src/lib/automatic-selection.ts";
import { regionCode } from "../../../src/lib/regions.ts";
import { ChainDialog, chainOpen, openChain } from "../components/ChainDialog.tsx";
import { NodeTlsButton } from "../components/NodeTlsDialog.tsx";
import { t, tx } from "../i18n.ts";
import { selectNode } from "../stores/connection.ts";
import { busy, connected } from "../stores/core.ts";
import { openTab } from "../stores/navigation.ts";
import {
  automaticSelection,
  chainActive,
  coldLatencies,
  nodes,
  probeErrors,
  profileKind,
  selectedNode,
  warmedLatencies,
} from "../stores/nodes.ts";
import { nodeSort, savePreferences } from "../stores/preferences.ts";
import {
  latencyLabel,
  latencyTone,
  probeCancelling,
  probeProgress,
  probeSummary,
  probeTotal,
  retestNode,
  sortedNodes,
  testing,
  testLatencies,
} from "../stores/probe.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { pillColors } from "../ui/Pill.tsx";
import { SearchField } from "../ui/SearchField.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { tip } from "../ui/tip.tsx";

const automaticName = () =>
  nodes().find(node => node.id === automaticSelection()?.tag)?.name || t("nodes.selectingANode");

/** The hint over a latency pill: why it failed, or what the figure measures. */
function latencyHint(id: string) {
  const cold = coldLatencies()[id];
  const detail =
    tx(probeErrors()[id] ?? "") ||
    (cold
      ? t(warmedLatencies()[id] ? "nodes.requestTimeAfterConnectionSetup" : "nodes.firstConnectionMsSecondTest", {
          delay: cold,
        })
      : t("nodes.requestLatencyThroughTheNode"));
  return `${detail}\n${t("nodes.clickToRetest")}`;
}

/** The cards on screen, by node, for the arrow keys to move between. */
const cards = new Map<string, ViewRef>();

function NodeCard(props: { id: () => string; onKey: (event: KeyEvent, id: string) => void }) {
  let card: ViewRef | undefined;
  effect(() => {
    const id = props.id();
    if (card) cards.set(id, card);
    cleanup(() => {
      if (cards.get(id) === card) cards.delete(id);
    });
  });
  const automatic = () => props.id() === AUTOMATIC_NODE_ID;
  const node = () => nodes().find(item => item.id === props.id());
  const selected = () => selectedNode() === props.id();
  const disabled = () => (automatic() ? busy() || !nodes().some(item => item.agentOnline) : !node()?.agentOnline);
  const name = () => (automatic() ? t("nodes.automatic") : (node()?.name ?? ""));
  const detail = () => {
    const first = automatic()
      ? selected() && connected()
        ? automaticName()
        : t("nodes.autoSwitch")
      : (node()?.protocol ?? "");
    return selected() ? `${first} · ${t("common.inUse")}` : first;
  };
  // A node that was never tested shows nothing rather than "not tested".
  const measured = () => automatic() || latencyLabel(props.id()) !== "nodes.notTested";
  const colors = () => pillColors[latencyTone(props.id())];
  return (
    // The keys are taken by a view around the button: a button reports none itself.
    <View
      captureKeys={["left", "right", "up", "down", "home", "end"]}
      onKeyDown={event => props.onKey(event, props.id())}
    >
      <Press
        role="radio"
        accessibilityState={{ checked: selected() }}
        disabled={disabled()}
        tooltip={tip(automatic() ? t("nodes.checksEvery3MinutesAnd") : name())}
        onPress={() => void selectNode(props.id())}
        ref={(node: ViewRef) => {
          card = node;
          cards.set(props.id(), node);
        }}
        class={`h-14 w-full flex-row items-center gap-3 rounded-field border border-transparent px-3 disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring ${selected() ? "bg-selected" : "enabled:hover:bg-hover"}`}
      >
        <View
          class={`h-7 w-10 shrink-0 items-center justify-center rounded-field ${selected() ? "bg-background" : "bg-pill-bg"}`}
        >
          <If
            when={automatic()}
            else={
              <Text
                class={`text-body font-bold tracking-[0.04em] ${selected() ? "text-accent-text" : "text-pill-text"}`}
              >
                {regionCode(node()?.region ?? "", node()?.name ?? "") || "··"}
              </Text>
            }
          >
            <Icon name="zap" class={`size-4 ${selected() ? "tint-accent-text" : "tint-pill-text"}`} />
          </If>
        </View>
        <View class="min-w-0 flex-1">
          <Text class="truncate text-body text-foreground">{name()}</Text>
          <Text class="truncate text-caption leading-4 text-muted-foreground">{detail()}</Text>
        </View>
        <If when={measured()}>
          <Press
            disabled={automatic()}
            focusable={!automatic()}
            accessibilityLabel={tx(latencyLabel(props.id()))}
            tooltip={
              automatic() ? undefined : (
                <Tooltip
                  placement="bottom"
                  offset={6}
                  margin={8}
                  class="max-w-[280px] rounded-field bg-foreground px-[11px] py-2 shadow-popover dark:shadow-popover-dark"
                >
                  <Text class="text-body leading-[1.55] text-background">{latencyHint(props.id())}</Text>
                </Tooltip>
              )
            }
            onPress={() => void retestNode(props.id())}
            class={`shrink-0 rounded-full border border-transparent px-2 py-px ${colors().box} ${automatic() ? "" : colors().ring}`}
          >
            <Text class={`text-body font-semibold leading-[18px] tabular-nums ${colors().text}`}>
              {tx(latencyLabel(props.id()))}
            </Text>
          </Press>
        </If>
        <If when={selected()}>
          <Icon name="check" class="size-[18px] shrink-0 tint-primary" />
        </If>
      </Press>
    </View>
  );
}

function Empty(props: { title: string; children?: any }) {
  return (
    <View role="status" class="items-center justify-center gap-3 px-4 py-8">
      {props.children}
      <Text class="text-center text-body font-medium text-muted-foreground">{props.title}</Text>
    </View>
  );
}

export function Nodes() {
  const query = signal("");
  const keyword = () => query().trim().toLowerCase();
  // Auto-select sits in the grid like any node, so it follows the search box too.
  const showAutomatic = () =>
    !keyword() || [t("nodes.automatic"), "auto"].some(text => text.toLowerCase().includes(keyword()));
  const visible = () =>
    keyword()
      ? sortedNodes().filter(node =>
          [node.name, tx(node.region), node.protocol].join(" ").toLowerCase().includes(keyword())
        )
      : sortedNodes();
  // A search that narrows the list tests just the matches.
  const filtered = () => Boolean(keyword()) && visible().length < nodes().length;
  const items = () => [...(showAutomatic() ? [AUTOMATIC_NODE_ID] : []), ...visible().map(node => node.id)];
  let list: ListRef | undefined;
  // Arrows move across the two columns, Home and End to either end; nodes that cannot be chosen
  // are passed over.
  function moveFocus(event: KeyEvent, id: string) {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 };
    const all = items();
    const usable = (at: number) => {
      const key = all[at]!;
      return key === AUTOMATIC_NODE_ID
        ? nodes().some(node => node.agentOnline)
        : nodes().some(node => node.id === key && node.agentOnline);
    };
    let next: number;
    let step: number;
    if (event.key === "Home" || event.key === "End") {
      step = event.key === "Home" ? 1 : -1;
      next = event.key === "Home" ? 0 : all.length - 1;
    } else {
      step = steps[event.key] ?? 0;
      if (!step) return;
      next = all.indexOf(id) + step;
    }
    while (next >= 0 && next < all.length && !usable(next)) next += step;
    const target = all[next];
    if (!target) return;
    if (cards.has(target)) return cards.get(target)!.focus();
    // Outside the rows the list has built: scroll there, then focus what it builds.
    list?.scrollToIndex({ index: next });
    setTimeout(() => cards.get(target)?.focus(), 50);
  }
  // A new search or order starts at the top.
  effect(() => {
    keyword();
    nodeSort();
    list?.scrollToOffset({ offset: 0 });
  });

  return (
    <View class="min-h-0 flex-1 gap-4">
      <View class="flex-row items-center gap-2.5">
        <SearchField
          class="w-[420px] min-w-[210px] shrink"
          value={query()}
          label={t("nodes.searchNodes")}
          placeholder={t("nodes.searchByNameOrRegion")}
          onChange={value => query.set(value)}
        />
        <SelectMenu
          icon="sortDown"
          value={nodeSort()}
          label={t("nodes.nodeOrder")}
          options={[
            { value: "default", label: t("nodes.originalOrder") },
            { value: "latency", label: t("nodes.lowestLatency") },
          ]}
          onChange={value => {
            nodeSort.set(value === "latency" ? "latency" : "default");
            savePreferences();
          }}
        />
        <Button
          variant="primary"
          class="min-w-[120px] shrink-0"
          icon="wifi"
          disabled={probeCancelling()}
          label={testing() ? t("nodes.stop") : filtered() ? t("nodes.testFiltered") : t("nodes.testAll")}
          onPress={() => void testLatencies(filtered() ? visible().map(node => node.id) : undefined)}
        />
        <NodeTlsButton />
        <Press
          accessibilityLabel={t("chain.title")}
          tooltip={tip(t("chain.title"))}
          onPress={openChain}
          class={`h-8 w-11 shrink-0 items-center justify-center rounded-field border focus-visible:outline-3 focus-visible:outline-ring ${chainActive() ? "border-primary bg-selected" : "border-border bg-background hover:border-selected-border"}`}
        >
          <Icon name="link" class="size-[18px] tint-primary" />
        </Press>
      </View>

      <If
        when={nodes().length}
        else={
          <Empty title={t("nodes.thisSubscriptionHasNoAvailable")}>
            <Icon name="wifi" class="size-6 tint-muted-foreground" />
            <Button variant="primary" label={t("nodes.manageSubscriptions")} onPress={() => openTab("sub")} />
          </Empty>
        }
      >
        <View class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Text class="text-body text-muted-foreground">
            {t("nodes.all")} <Text class="font-semibold text-foreground">{`${nodes().length}`}</Text>
            {profileKind() === "external"
              ? ""
              : ` · ${t("nodes.available")} ${nodes().filter(node => node.agentOnline).length}`}
          </Text>
          <If when={probeSummary()}>
            <View role="status" class="flex-row flex-wrap items-center gap-3">
              <Text class="text-body text-muted-foreground">{tx(probeSummary())}</Text>
              <If when={testing()}>
                <View
                  accessibilityLabel={t("nodes.nodeTestProgress")}
                  accessibilityValue={{ min: 0, max: probeTotal(), now: probeProgress() }}
                  class="h-[5px] w-[120px] overflow-hidden rounded-control bg-line"
                >
                  <View
                    class="h-full bg-primary"
                    style={{ width: `${probeTotal() ? (probeProgress() / probeTotal()) * 100 : 0}%` }}
                  />
                </View>
              </If>
            </View>
          </If>
        </View>
        <If when={items().length} else={<Empty title={t("nodes.noMatchingNodes")} />}>
          <List
            each={items()}
            numColumns={2}
            estimatedItemSize={64}
            keyExtractor={(id: string) => id}
            accessibilityLabel={t("nodes.availableNodes")}
            contentClass="gap-2"
            class="min-h-0 flex-1"
            ref={(node: ListRef) => (list = node)}
          >
            {(id: () => string) => <NodeCard id={id} onKey={moveFocus} />}
          </List>
        </If>
      </If>
      <ChainDialog />
    </View>
  );
}
