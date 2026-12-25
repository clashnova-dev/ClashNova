// lib/pages/nodes_page.dart. Airport nodes (accounts) are not ported: the released app has accounts off.
import { List, safeAreaInsets, signal, View, windowSize } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { IconButton, Page } from "../components/Page.tsx";
import { Select } from "../components/Select.tsx";
import { TextField } from "../components/TextField.tsx";
import { CodeChip, EmptyState, Gap, Pill } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { open } from "../nav.ts";
import { busy, connected } from "../stores/app.ts";
import {
  chipCode,
  nodeSort,
  probeNeedsReconnect,
  refreshActive,
  sortedNodes,
  testLatencies,
  type NodeSort,
} from "../stores/nodes.ts";
import { latencies, probeAllFailed, probeDone, probeTotal, testing } from "../stores/probe.ts";
import {
  activeNodes,
  chain,
  chainSummary,
  currentSub,
  refreshErrors,
  selectedNodeId,
  selectNode,
  subKey,
  tlsNodes,
  type ProxyNode,
} from "../stores/subscriptions.ts";
import { latencyTone } from "../theme.ts";
import { createNodeTlsDialog } from "./NodeTlsDialog.tsx";

type Row = { key: string; node?: ProxyNode; second?: ProxyNode; auto?: boolean };

function SelectableRow(props: {
  chip: { code?: string; icon?: "zap" };
  title: string;
  subtitle: string;
  latency?: number;
  selected: boolean;
  onPress: () => void;
}) {
  const failure = () => t(props.latency === -1 ? "nodes.timeout" : "nodes.failed");
  return (
    <View
      role="button"
      accessibilityState={{ selected: props.selected }}
      onPress={() => props.onPress()}
      class={`flex-row items-center active:bg-hover ${props.selected ? "bg-selected" : ""}`}
      style={{ padding: 12, borderRadius: 12 }}
    >
      <CodeChip code={props.chip.code} icon={props.chip.icon} />
      <Gap width={12} />
      <View class="flex-1">
        <Label class="truncate text-foreground" text={props.title} weight="600" />
        <If when={props.subtitle}>
          <Gap height={2} />
          <Label class="truncate text-muted-foreground" text={props.subtitle} size={12} />
        </If>
      </View>
      <Gap width={8} />
      <If when={props.latency !== undefined}>
        <Pill
          label={props.latency! < 0 ? failure() : `${props.latency} ms`}
          tone={props.latency! < 0 ? "bad" : latencyTone(props.latency!)}
        />
      </If>
      <If when={props.selected}>
        <Gap width={8} />
        <Icon name="circleCheck" size={20} class="tint-primary" />
      </If>
    </View>
  );
}

function NodeTile(props: { node: ProxyNode }) {
  return (
    <SelectableRow
      chip={{ code: chipCode(props.node.type) }}
      title={props.node.name || t("nodes.unnamed")}
      subtitle={props.node.detail}
      latency={latencies()[props.node.id]}
      selected={props.node.id === selectedNodeId()}
      onPress={() => void selectNode(props.node.id)}
    />
  );
}

function AutoTile() {
  return (
    <SelectableRow
      chip={{ icon: "zap" }}
      title={t("home.autoSelect")}
      subtitle={t("nodes.autoDesc")}
      selected={selectedNodeId() === ""}
      onPress={() => void selectNode("")}
    />
  );
}

/** The list's sort, search and latency test. */
function Tools(props: { keyword: string; onSearch: (value: string) => void }) {
  const label = () => {
    if (testing()) return t("nodes.stopProgress", { done: probeDone(), total: probeTotal() });
    return connected() ? t("nodes.testAll") : `TCP · ${t("nodes.testAll")}`;
  };
  const disabled = () => probeNeedsReconnect() && !testing();
  const content = () => (disabled() ? "text-foreground/38" : "text-primary-foreground");
  return (
    <View style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 }}>
      <TextField
        dense
        icon="search"
        label={t("nodes.search")}
        placeholder={t("nodes.search")}
        value={props.keyword}
        onChange={props.onSearch}
      />
      <Gap height={10} />
      <View class="flex-row" style={{ gap: 10 }}>
        <View class="flex-1">
          <Select<NodeSort>
            icon="arrowDownWideNarrow"
            value={nodeSort()}
            onChange={value => nodeSort.set(value)}
            options={[
              { value: "default", label: t("nodes.sortDefault") },
              { value: "latency", label: t("nodes.sortLatency") },
            ]}
          />
        </View>
        <View class="flex-1">
          <View
            role="button"
            accessibilityState={{ disabled: disabled() }}
            onPress={() => {
              if (!disabled()) void testLatencies();
            }}
            class={`flex-row items-center justify-center rounded-lg active:opacity-90 ${disabled() ? "bg-foreground/12" : testing() ? "bg-fair" : "bg-primary"}`}
            style={{ height: 40, paddingHorizontal: 12 }}
          >
            <Icon
              name={testing() ? "square" : "wifi"}
              size={18}
              class={disabled() ? "tint-foreground/38" : "tint-primary-foreground"}
            />
            <Gap width={8} />
            <Label class={`truncate ${content()}`} text={label()} size={15} weight="600" spacing={0} height={null} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** The count, and the progress of a running test. */
function MetaBar() {
  return (
    <View class="flex-row items-center" style={{ paddingHorizontal: 20, paddingBottom: 6 }}>
      <Label class="flex-1 text-muted-foreground" text={t("nodes.metaCount", { total: activeNodes().length })} size={13} />
      <If when={testing()}>
        <View class="overflow-hidden bg-line" style={{ width: 90, height: 5, borderRadius: 4 }}>
          <View class="bg-primary" style={{ height: 5, width: probeTotal() ? (90 * probeDone()) / probeTotal() : 0 }} />
        </View>
      </If>
    </View>
  );
}

/** The way to the chain builder, showing the chain while one is active. */
function ChainEntry() {
  const active = () => chain().length >= 2;
  return (
    <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
      <View
        role="button"
        onPress={() => open("chain")}
        class={`flex-row items-center active:bg-hover ${active() ? "bg-selected" : "bg-card"}`}
        style={{ padding: 12, borderRadius: 12 }}
      >
        <CodeChip icon="link" />
        <Gap width={12} />
        <View class="flex-1">
          <Label class="text-foreground" text={t("chain.title")} weight="600" />
          <Gap height={2} />
          <Label
            class="truncate text-muted-foreground"
            text={active() ? chainSummary() : t("chain.entryHint")}
            size={12}
          />
        </View>
        <If when={active()}>
          <Pill label={t("chain.active")} tone="good" />
          <Gap width={6} />
        </If>
        <Icon name="chevronRight" size={20} class="tint-muted-foreground" />
      </View>
    </View>
  );
}

export function NodesPage() {
  const insets = safeAreaInsets();
  const keyword = signal("");
  const tls = createNodeTlsDialog();
  const editTls = () => {
    const { sub, nodes } = tlsNodes();
    if (sub && !busy() && !testing()) tls.show(sub, nodes);
  };

  const matches = () => {
    const text = keyword().trim().toLowerCase();
    if (!text) return sortedNodes();
    return sortedNodes().filter(node => [node.name, node.detail, node.type].join(" ").toLowerCase().includes(text));
  };
  // Two columns beside each other on a wide screen (iPad), the automatic choice above them.
  const wide = () => windowSize().width >= 720;
  const rows = (): Row[] => {
    const nodes = matches();
    const list: Row[] = [{ key: "auto", auto: true }];
    for (let index = 0; index < nodes.length; index += wide() ? 2 : 1) {
      const node = nodes[index]!;
      list.push({ key: `node ${node.id}`, node, second: wide() ? nodes[index + 1] : undefined });
    }
    return list;
  };
  const warning = () => {
    const sub = currentSub();
    const refresh = sub ? refreshErrors()[subKey(sub)] : undefined;
    if (refresh !== undefined && !probeNeedsReconnect()) return refresh;
    if (probeNeedsReconnect()) return t("msg.probeReconnect");
    return probeAllFailed() ? t("msg.allFailed", { total: probeTotal() }) : "";
  };

  return (
    <Page
      title={t("nodes.title")}
      back
      actions={
        <>
          <If when={tlsNodes().nodes.length > 0}>
            <IconButton icon="slidersHorizontal" label={t("tls.title")} disabled={busy() || testing()} onPress={editTls} />
          </If>
          <IconButton icon="refreshCw" label={t("common.refresh")} onPress={() => void refreshActive()} />
        </>
      }
    >
      <Tools keyword={keyword()} onSearch={value => keyword.set(value)} />
      <If when={warning()}>
        <View style={{ paddingHorizontal: 20 }}>
          <Label class="text-fair" text={warning()} />
        </View>
      </If>
      <MetaBar />
      <If
        when={activeNodes().length > 0}
        else={
          <View class="flex-1" style={{ paddingTop: windowSize().height * 0.2 }}>
            <EmptyState inline title={t("nodes.empty")} hint={t("nodes.emptyHintLocal")} />
          </View>
        }
      >
        <ChainEntry />
        <If
          when={matches().length > 0}
          else={<EmptyState title={t("nodes.noMatch")} hint={t("nodes.noMatchHint")} />}
        >
          <List
            class="flex-1"
            each={rows()}
            keyExtractor={row => row.key}
            estimatedItemSize={63}
            separator={() => <Gap height={8} />}
            contentStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 20 + insets().bottom }}
            onRefresh={() => void refreshActive()}
          >
            {row => (
              <If
                when={row().auto}
                else={
                  <If when={wide()} else={<NodeTile node={row().node!} />}>
                    <View class="flex-row" style={{ gap: 8, height: 84 }}>
                      <View class="flex-1 justify-center">
                        <NodeTile node={row().node!} />
                      </View>
                      <View class="flex-1 justify-center">
                        <If when={row().second}>
                          <NodeTile node={row().second!} />
                        </If>
                      </View>
                    </View>
                  </If>
                }
              >
                <AutoTile />
              </If>
            )}
          </List>
        </If>
      </If>
      <tls.Dialog />
    </Page>
  );
}
