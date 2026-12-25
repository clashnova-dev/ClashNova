// lib/pages/chain_page.dart: an ordered proxy chain, entry first. A chain takes effect from two
// nodes on; the edits stay on the page until applied.
import { batch, createAnimatedValue, effect, PanResponder, safeAreaInsets, Scroll, signal, View, windowSize } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { OptionSheet } from "../components/OptionSheet.tsx";
import { IconButton, Page, TextButton } from "../components/Page.tsx";
import { showSnackBar } from "../components/SnackBar.tsx";
import { CodeChip, EmptyState, FilledButton, Gap, OutlinedButton, Pill } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { nav } from "../nav.ts";
import { chipCode } from "../stores/nodes.ts";
import { activeNodes, chain, setChain } from "../stores/subscriptions.ts";

// A row is 68 high (its button sets the height), with 8 under it.
const slot = 76;

/** The row a finger is dragging: where it was taken and where it would land. */
type Drag = { id: string; from: number; to: number };

export function ChainPage() {
  const insets = safeAreaInsets();
  const ids = signal([...chain()]);
  const drag = signal<Drag | null>(null);
  const picking = signal(false);

  const nodeOf = (id: string) => activeNodes().find(node => node.id === id);
  const nameOf = (id: string) => nodeOf(id)?.name ?? id;
  const available = () => activeNodes().filter(node => !ids().includes(node.id));
  const role = (index: number) =>
    ids().length < 2
      ? t("chain.node")
      : index === 0
        ? t("chain.entry")
        : index === ids().length - 1
          ? t("chain.exit")
          : t("chain.relay");

  const drop = () => {
    const moved = drag();
    if (!moved) return;
    const next = [...ids()];
    next.splice(moved.to, 0, ...next.splice(moved.from, 1));
    batch(() => {
      ids.set(next);
      drag.set(null);
    });
  };
  const add = () => {
    if (available().length === 0) showSnackBar(t("chain.allAdded"));
    else picking.set(true);
  };
  const apply = async () => {
    await setChain(ids());
    nav.pop();
  };

  return (
    <Page
      title={t("chain.title")}
      back
      actions={
        <If when={ids().length > 0}>
          <TextButton label={t("chain.clear")} tint="text-bad" onPress={() => ids.set([])} />
        </If>
      }
    >
      <View style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 }}>
        <View class="flex-row items-center bg-card" style={{ padding: 14, borderRadius: 12 }}>
          <Icon name="link" size={18} class="tint-primary" />
          <Gap width={10} />
          <View class="flex-1">
            <Label
              class="text-muted-foreground"
              text={
                ids().length >= 2
                  ? [t("chain.device"), ...ids().map(nameOf), t("chain.target")].join(" → ")
                  : t("chain.hint")
              }
              size={12}
              height={1.5}
            />
          </View>
        </View>
      </View>
      <Scroll style={{ flex: 1 }}>
        <If
          when={ids().length > 0}
          else={
            <View style={{ paddingTop: windowSize().height * 0.12 }}>
              <EmptyState inline title={t("chain.empty")} hint={t("chain.emptyHint")} />
            </View>
          }
        >
          <View style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
            <Each of={ids()}>
              {(id, index) => (
                <ChainRow
                  id={id()}
                  index={index()}
                  count={ids().length}
                  role={role(index())}
                  name={nameOf(id())}
                  detail={nodeOf(id())?.detail ?? ""}
                  drag={drag()}
                  onDrag={next => drag.set(next)}
                  onDrop={drop}
                  onRemove={() => ids.set(ids().filter(other => other !== id()))}
                />
              )}
            </Each>
          </View>
        </If>
      </Scroll>
      <View style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12 + insets().bottom }}>
        {/* 46 high inside Material's 48 touch target. */}
        <View style={{ paddingVertical: 1 }}>
          <OutlinedButton label={t("chain.add")} icon="plus" iconSize={20} tone="brand" height={46} onPress={add} />
        </View>
        <Gap height={10} />
        <FilledButton label={ids().length >= 2 ? t("chain.apply") : t("chain.applyOff")} onPress={() => void apply()} />
      </View>
      <OptionSheet open={picking()} title={t("chain.pick")} bottom={12} onClose={() => picking.set(false)}>
        <Each of={available()} key={node => node.id}>
          {(node, index) => (
            <View
              testID={`pick-${node().id}`}
              role="button"
              onPress={() => {
                const picked = node().id;
                picking.set(false);
                ids.set([...ids(), picked]);
              }}
              class="flex-row items-center rounded-lg active:bg-hover"
              style={{ paddingHorizontal: 8, paddingVertical: 10, marginTop: index() === 0 ? 0 : 6 }}
            >
              <CodeChip code={chipCode(node().type)} />
              <Gap width={12} />
              <View class="flex-1">
                <Label class="truncate text-foreground" text={node().name || t("nodes.unnamed")} weight="600" />
                <If when={node().detail}>
                  <Gap height={2} />
                  <Label class="truncate text-muted-foreground" text={node().detail} size={12} />
                </If>
              </View>
            </View>
          )}
        </Each>
      </OptionSheet>
    </Page>
  );
}

function ChainRow(props: {
  id: string;
  index: number;
  count: number;
  role: string;
  name: string;
  detail: string;
  drag: Drag | null;
  onDrag: (drag: Drag) => void;
  onDrop: () => void;
  onRemove: () => void;
}) {
  const offset = createAnimatedValue(0);
  const lifted = () => props.drag?.id === props.id;
  // The others make room for the dragged row; a drop puts every row back where the list has it.
  effect(() => {
    const drag = props.drag;
    if (!drag) {
      offset.set(0);
      return;
    }
    if (drag.id === props.id) return;
    const index = props.index;
    const shift = index > drag.from && index <= drag.to ? -slot : index < drag.from && index >= drag.to ? slot : 0;
    void offset.timing(shift, { duration: 200 });
  });
  // The handle takes the drag as soon as it is touched, as Flutter's drag start listener does.
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => props.onDrag({ id: props.id, from: props.index, to: props.index }),
    onPanResponderMove: (_, gesture) => {
      offset.set(gesture.dy);
      const to = Math.min(props.count - 1, Math.max(0, props.index + Math.round(gesture.dy / slot)));
      if (props.drag && props.drag.to !== to) props.onDrag({ ...props.drag, to });
    },
    onPanResponderRelease: () => props.onDrop(),
    onPanResponderTerminate: () => props.onDrop(),
    onPanResponderTerminationRequest: () => false,
  });

  return (
    <View style={{ paddingBottom: 8, zIndex: lifted() ? 1 : 0, transform: [{ translateY: offset }] }}>
      <View
        class="flex-row items-center bg-card"
        style={{
          paddingLeft: 12,
          paddingTop: 10,
          paddingRight: 8,
          paddingBottom: 10,
          borderRadius: 12,
          ...(lifted() ? { boxShadow: "0 3px 10px rgba(0, 0, 0, 0.2)" } : {}),
        }}
      >
        <Pill label={props.role} tone="brand" />
        <Gap width={12} />
        <View class="flex-1">
          <Label class="truncate text-foreground" text={props.name} weight="600" />
          <If when={props.detail}>
            <Gap height={2} />
            <Label class="truncate text-muted-foreground" text={props.detail} size={12} />
          </If>
        </View>
        <IconButton icon="circleMinus" size={20} tint="tint-muted-foreground" label={t("common.delete")} onPress={props.onRemove} />
        <View testID={`grip-${props.id}`} {...pan.panHandlers} style={{ paddingLeft: 2, paddingRight: 4, paddingVertical: 14 }}>
          <Icon name="gripVertical" size={20} class="tint-muted-foreground" />
        </View>
      </View>
    </View>
  );
}
