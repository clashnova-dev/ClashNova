// The proxy chain editor of pages/nodes/index.vue: a draft of hops, reordered by dragging, saved as
// named groups and applied on demand.
import { effect, PanResponder, Scroll, signal, Text, untracked, View } from "nsh";
import { Button as Press, Dialog, Input } from "nsh/base";
import { t, tx } from "../i18n.ts";
import { commitChain } from "../stores/connection.ts";
import { busy } from "../stores/core.ts";
import {
  chain,
  chainActive,
  chainGroups,
  deleteChainGroup,
  latencies,
  nodes,
  saveChainGroup,
} from "../stores/nodes.ts";
import {
  chainDelay,
  chainError,
  chainTesting,
  clearChainTest,
  latencyLabel,
  latencyTone,
  testChain,
} from "../stores/probe.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Pill } from "../ui/Pill.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";

export const chainOpen = signal(false);
const draft = signal<string[]>([]);
const editingId = signal("");
const groupName = signal("");

const nodeName = (id: string) => nodes().find(node => node.id === id)?.name || id;
const nodeProtocol = (id: string) => nodes().find(node => node.id === id)?.protocol || "";

function loadGroup(id: string) {
  const group = chainGroups().find(item => item.id === id);
  if (!group) return;
  editingId.set(group.id);
  groupName.set(group.name);
  draft.set([...group.nodes]);
}

function newGroup(hops: string[] = []) {
  editingId.set("");
  groupName.set("");
  draft.set(hops);
}

function removeGroup() {
  if (!editingId()) return;
  deleteChainGroup(editingId());
  const first = chainGroups()[0];
  if (first) loadGroup(first.id);
  else newGroup();
}

function saveGroup() {
  const name = groupName().trim();
  if (!name || draft().length < 2) return;
  editingId.set(saveChainGroup(name, draft(), editingId() || undefined));
}

async function applyChain() {
  const name = groupName().trim();
  if (name && draft().length) editingId.set(saveChainGroup(name, draft(), editingId() || undefined));
  await commitChain([...draft()]);
  chainOpen.set(false);
}

export function openChain() {
  // The group that matches the applied chain, else the first group when none is applied, else the
  // applied chain on its own.
  const applied = chain();
  const groups = chainGroups();
  const match = groups.find(
    group => group.nodes.length === applied.length && group.nodes.every((node, i) => node === applied[i])
  );
  if (match) loadGroup(match.id);
  else if (groups.length && !applied.length) loadGroup(groups[0].id);
  else newGroup([...applied]);
  chainOpen.set(true);
}

// Rows are a fixed height with an arrow between them, so a drag maps to a position by distance.
const ROW = 50;
const STEP = ROW + 20;

const dragging = signal<number | null>(null);
const over = signal<number | null>(null);

function Grip(props: { id: () => string; index: () => number }) {
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      dragging.set(props.index());
      over.set(props.index());
    },
    onPanResponderMove: (_, gesture) => {
      const from = untracked(dragging);
      if (from === null) return;
      over.set(Math.max(0, Math.min(untracked(draft).length - 1, from + Math.round(gesture.dy / STEP))));
    },
    onPanResponderRelease: () => {
      const from = untracked(dragging);
      const to = untracked(over);
      if (from !== null && to !== null && from !== to) {
        const copy = [...untracked(draft)];
        const [moved] = copy.splice(from, 1);
        copy.splice(to, 0, moved);
        draft.set(copy);
      }
      dragging.set(null);
      over.set(null);
    },
    onPanResponderTerminate: () => {
      dragging.set(null);
      over.set(null);
    },
  });
  return (
    <View {...responder.panHandlers} testID={`grip-${props.id()}`} accessibilityElementsHidden class="cursor-grab">
      <Icon name="grip" class="size-[17px] tint-muted-foreground" />
    </View>
  );
}

function role(index: number) {
  const count = draft().length;
  if (count < 2) return { label: t("chain.node"), box: "bg-selected", text: "text-accent-text" };
  if (index === 0) return { label: t("chain.entry"), box: "bg-success-bg", text: "text-success" };
  if (index === count - 1) return { label: t("chain.exit"), box: "bg-warn-bg", text: "text-warn" };
  return { label: t("chain.relay"), box: "bg-selected", text: "text-accent-text" };
}

// Only a node that was measured, or is being, shows a latency.
const measured = (id: string) => latencyLabel(id) !== "nodes.notTested";

function Hop(props: { id: () => string; index: () => number }) {
  const lifted = () => dragging() === props.index();
  const target = () => over() === props.index() && !lifted();
  return (
    <View>
      <View
        class={`h-[50px] flex-row items-center gap-[9px] rounded-card border bg-surface pl-1.5 pr-2 ${target() ? "border-primary" : "border-line"} ${lifted() ? "opacity-40" : ""}`}
      >
        <Grip id={props.id} index={props.index} />
        <View class={`shrink-0 rounded-full px-3 py-1 ${role(props.index()).box}`}>
          <Text class={`text-[12.5px] font-semibold ${role(props.index()).text}`}>{role(props.index()).label}</Text>
        </View>
        <Text class="min-w-10 flex-1 truncate text-body font-medium text-foreground">{nodeName(props.id())}</Text>
        <If when={nodeProtocol(props.id())}>
          <View class="shrink-0 rounded-control bg-hover px-[9px] py-[3px]">
            <Text class="text-caption text-muted-foreground">{nodeProtocol(props.id())}</Text>
          </View>
        </If>
        <If when={measured(props.id())}>
          <Pill tone={latencyTone(props.id())} label={tx(latencyLabel(props.id()))} />
        </If>
        <Press
          accessibilityLabel={t("chain.remove")}
          onPress={() => draft.set(draft().filter((_, i) => i !== props.index()))}
          class="size-8 items-center justify-center rounded-field enabled:hover:bg-danger-bg"
        >
          <Icon name="trash" class="size-[18px] tint-danger" />
        </Press>
      </View>
      <If when={props.index() < draft().length - 1}>
        <View class="h-5 items-center justify-center">
          <Icon name="arrowDown" class="size-4 tint-muted-foreground" />
        </View>
      </If>
    </View>
  );
}

const delayTone = () => {
  const delay = chainDelay();
  return delay === null ? "idle" : delay <= 100 ? "good" : delay <= 300 ? "fair" : "bad";
};

export function ChainDialog() {
  // Editing the chain invalidates the measurement of its previous order.
  effect(() => {
    draft();
    untracked(clearChainTest);
  });
  const flow = () => `${t("chain.device")} → ${draft().map(nodeName).join(" → ")} → ${t("chain.target")}`;
  const groupOptions = () => [
    { value: "", label: t("chain.newChain") },
    ...chainGroups().map(group => ({ value: group.id, label: group.name })),
  ];
  const addOptions = () => [
    { value: "", label: t("chain.add") },
    ...nodes()
      .filter(node => !draft().includes(node.id))
      .map(node => {
        const delay = latencies()[node.id];
        return { value: node.id, label: node.name, meta: delay !== undefined && delay >= 0 ? `${delay} ms` : "" };
      }),
  ];
  return (
    <Dialog
      open={chainOpen()}
      animation="none"
      autoFocus={false}
      accessibilityLabel={t("chain.title")}
      onOpenChange={event => {
        if (!event.open) chainOpen.set(false);
      }}
      backdropClass="bg-overlay"
      class="m-auto h-[82%] max-h-[680px] w-[640px] max-w-[94%] gap-3.5 rounded-card bg-background p-[22px] shadow-popover dark:shadow-popover-dark"
    >
      <View class="flex-row items-center justify-between gap-4">
        <Text class="text-metric font-[650] text-foreground" role="header">
          {t("chain.title")}
        </Text>
        <Button
          variant="close"
          icon="close"
          iconClass="size-5"
          accessibilityLabel={t("common.close")}
          onPress={() => chainOpen.set(false)}
        />
      </View>

      <View class="flex-row items-stretch gap-2">
        <View class="w-[170px] min-w-[120px] shrink">
          <SelectMenu
            class="min-w-0"
            icon="link"
            value={editingId()}
            label={t("chain.groups")}
            options={groupOptions()}
            onChange={id => (id ? loadGroup(id) : newGroup())}
          />
        </View>
        <Input
          value={groupName()}
          placeholder={t("chain.namePlaceholder")}
          accessibilityLabel={t("chain.namePlaceholder")}
          maxLength={40}
          autoCorrect={false}
          autoCapitalize="none"
          onChange={event => groupName.set(event.value)}
          class="h-8 min-w-0 flex-1 rounded-field border border-border bg-background px-3 text-body text-foreground focus:border-selected-border placeholder:text-muted-foreground"
        />
        <Press
          disabled={!editingId()}
          accessibilityLabel={t("chain.deleteGroup")}
          onPress={removeGroup}
          class="h-8 w-10 items-center justify-center rounded-field border border-border bg-background enabled:hover:border-selected-border disabled:opacity-40"
        >
          <Icon name="trash" class="size-4 tint-danger" />
        </Press>
      </View>

      <View class="flex-row flex-wrap items-center gap-2">
        <Text class="shrink text-body leading-[21px] text-muted-foreground">
          {draft().length >= 2 ? flow() : t("chain.hint")}
        </Text>
        <If when={chainTesting()}>
          <Pill tone="idle" label={t("chain.testing")} />
        </If>
        <If when={!chainTesting() && chainError()}>
          <Pill tone="bad" label={t("chain.testFailed")} />
        </If>
        <If when={!chainTesting() && !chainError() && chainDelay() !== null}>
          <Pill tone={delayTone()} label={`${chainDelay()} ms`} />
        </If>
      </View>
      <If when={chainError() && !chainTesting()}>
        <Text role="alert" class="-mt-1.5 text-caption leading-[18px] text-danger">
          {tx(chainError())}
        </Text>
      </If>

      <View class="flex-row items-stretch gap-2.5">
        <View class="min-w-0 flex-1">
          <SelectMenu
            class="min-w-0"
            icon="plus"
            value=""
            label={t("chain.add")}
            options={addOptions()}
            onChange={id => id && draft.set([...draft(), id])}
          />
        </View>
        <Press
          disabled={draft().length < 2}
          onPress={() => void testChain(draft())}
          class="h-8 flex-row items-center gap-[7px] rounded-field border border-border bg-background px-4 enabled:hover:border-selected-border disabled:opacity-50"
        >
          <Icon name="wifi" class="size-4 tint-primary" />
          <Text class="text-body text-strong">{chainTesting() ? t("chain.testing") : t("chain.test")}</Text>
        </Press>
      </View>

      <Scroll class="min-h-0 flex-1">
        <View class="min-h-full py-0.5">
          <If
            when={draft().length}
            else={
              <View class="flex-1 items-center justify-center">
                <Text class="text-center text-body text-muted-foreground">{t("chain.emptyHint")}</Text>
              </View>
            }
          >
            <Each of={draft()} key={(id: string) => id}>
              {(id, index) => <Hop id={id} index={index} />}
            </Each>
          </If>
        </View>
      </Scroll>

      <View class="flex-row items-center gap-2.5 pt-2">
        <Button disabled={!draft().length} label={t("chain.clear")} onPress={() => draft.set([])} />
        <View class="flex-1" />
        <Button disabled={!groupName().trim() || draft().length < 2} label={t("chain.saveGroup")} onPress={saveGroup} />
        <Button
          variant="primary"
          disabled={busy() || (draft().length < 2 && !chainActive())}
          label={draft().length >= 2 ? t("chain.apply") : t("chain.applyOff")}
          onPress={() => void applyChain()}
        />
      </View>
    </Dialog>
  );
}
