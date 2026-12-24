// pages/connections: the applications behind the traffic with a network policy for each, and the
// connections themselves.
import {
  batch,
  cleanup,
  computed,
  effect,
  lifecycle,
  List,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { Button as Press, Popover } from "nsh/base";
import {
  applicationGroups,
  connectionsForApp,
  type AppPolicy,
  type ApplicationGroup,
} from "../../../src/lib/app-policies.ts";
import { formatBytes as bytes } from "../../../src/lib/bytes.ts";
import {
  connectionEndpoint,
  refreshConnectionSelection,
  type ConnectionRow,
  type ConnectionSelection,
} from "../../../src/lib/connection-details.ts";
import { connectionSearch, type SearchOptions } from "../../../src/lib/connection-search.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { AppIcon } from "../components/AppIcon.tsx";
import { ConnectionDetails } from "../components/ConnectionDetails.tsx";
import { PolicyPanel, POLICY_SHORT } from "../components/PolicyPanel.tsx";
import { t, tx } from "../i18n.ts";
import { connections, system, type ConnectionList } from "../native.ts";
import { connectionNodeNames } from "../stores/nodes.ts";
import { appPolicies } from "../stores/policies.ts";
import { Icon } from "../ui/Icon.tsx";
import { SearchField } from "../ui/SearchField.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { RulesView } from "./Rules.tsx";
import { tip } from "../ui/tip.tsx";

type Section = "apps" | "connections" | "rules";
type Filter = "all" | "configured" | "proxy" | "direct" | "block";
type Group = ApplicationGroup<ConnectionRow>;
type Box = { left: number; top: number; width: number; height: number };

const APP_ROW = 48;
const ROW = 40;
const TABLE_MIN_WIDTH = 600;

/** Orders the watch calls, so a late reply cannot undo a newer one. */
let ticket = 0;

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
const host = (row: ConnectionRow) =>
  connectionEndpoint(row.metadata.host || row.metadata.destinationIP, row.metadata.destinationPort);
const savedPolicy = (app: string): AppPolicy =>
  Object.prototype.hasOwnProperty.call(appPolicies(), app) ? appPolicies()[app] : "inherit";

export function Connections() {
  const section = signal<Section>("apps");
  const connectionApp = signal<string | null>(null);
  const status = signal<"active" | "closed">("active");
  const query = signal("");
  const options = signal<SearchOptions>({ caseSensitive: false, wholeWord: false, regex: false });
  const filter = signal<Filter>("all");
  const snapshot = signal<ConnectionList>({
    session: 0,
    running: false,
    uploadTotal: 0,
    downloadTotal: 0,
    active: [],
    closed: [],
  });
  const error = signal("");
  const loadError = signal("");
  /** Policies picked but not saved, per application. */
  const drafts = signal<Record<string, AppPolicy>>({});
  const selection = signal<ConnectionSelection | undefined>(undefined);
  /** The application whose policy popover is open, as it was when opened. */
  const detail = signal<Group | null>(null);
  /** The session "close all" was asked for; `null` while it is not being asked. */
  const closeAllSession = signal<number | null>(null);
  const closing = signal(false);
  const size = signal({ width: 0, height: 0 });
  const tableSize = signal({ width: 0, height: 0 });
  // The popovers hang from an invisible view laid over the button that opened them, so a row that
  // moves as the list re-sorts does not drag its popover along.
  const box = signal<Box>({ left: 0, top: 0, width: 0, height: 0 });
  let page: ViewRef | undefined;
  let anchor: ViewRef | undefined;

  const dismiss = () =>
    batch(() => {
      detail.set(null);
      closeAllSession.set(null);
    });

  async function place(node: ViewRef | undefined) {
    const [target, origin] = await Promise.all([node?.measure(), page?.measure()]);
    if (!target || !origin) return false;
    box.set({
      left: target.pagePosition.x - origin.pagePosition.x,
      top: target.pagePosition.y - origin.pagePosition.y,
      width: target.bounds.size.width,
      height: target.bounds.size.height,
    });
    return true;
  }

  let stopped = false;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    try {
      const result = await connections.list();
      if (stopped) return;
      batch(() => {
        snapshot.set(result);
        selection.set(refreshConnectionSelection(untracked(selection), result));
        loadError.set("");
      });
    } catch {
      if (!stopped) loadError.set("connections.unableToLoadConnectionsMake");
    }
  }
  async function poll(current: number) {
    await refresh();
    if (current === run) timer = setTimeout(() => void poll(current), 1500);
  }
  // The core keeps the list only while this page is on screen.
  effect(() => {
    const shown = lifecycle() !== "background";
    const current = ++run;
    clearTimeout(timer);
    untracked(() => {
      void system.watchConnections("details", shown, ++ticket).catch(failure => error.set(reason(failure)));
      if (shown) void poll(current);
    });
  });
  cleanup(() => {
    stopped = true;
    run++;
    clearTimeout(timer);
    void system.watchConnections("details", false, ++ticket).catch(() => {});
  });

  const names = computed(connectionNodeNames);
  const chainOf = (row: ConnectionRow) => row.chains.map(tag => names()[tag] || tag).join(" / ") || "—";
  const search = computed(() => connectionSearch(query(), options()));
  const groups = computed<Group[]>(() => applicationGroups(snapshot().active, snapshot().closed, appPolicies()));
  const filteredGroups = computed(() => {
    const text = query().trim();
    const matcher = search();
    const wanted = filter();
    return groups().filter(group => {
      const saved = savedPolicy(group.app);
      if (wanted !== "all" && (wanted === "configured" ? saved === "inherit" : saved !== wanted)) return false;
      return !text || matcher.matches(`${group.app || t("connections.unknownApp")} ${group.exe}`);
    });
  });
  const scopedActive = computed(() => connectionsForApp(snapshot().active, connectionApp()));
  const scopedClosed = computed(() => connectionsForApp(snapshot().closed, connectionApp()));
  const filteredRows = computed(() => {
    const rows = status() === "active" ? scopedActive() : scopedClosed();
    if (!query().trim()) return rows;
    const matcher = search();
    return rows.filter(row => matcher.matches(`${host(row)} ${row.metadata.processPath} ${chainOf(row)}`));
  });
  const totalConnections = () => groups().reduce((sum, group) => sum + group.rows.length, 0);
  const detailGroup = () => groups().find(group => group.app === detail()?.app) ?? detail();
  const emptyText = () =>
    t(
      query()
        ? "connections.noMatchingConnections"
        : snapshot().running
          ? status() === "closed" && section() === "connections"
            ? "connections.noClosedConnections"
            : "connections.noActiveConnections"
          : "connections.connectToSeeNetworkRequests"
    );

  const changeSection = (next: Section) =>
    batch(() => {
      dismiss();
      selection.set(undefined);
      section.set(next);
      query.set("");
      connectionApp.set(null);
    });
  const showConnections = (app: string) =>
    batch(() => {
      dismiss();
      selection.set(undefined);
      connectionApp.set(app);
      query.set("");
      status.set("active");
      section.set("connections");
    });
  const openPolicy = async (group: Group, node: ViewRef | undefined) => {
    if (await place(node)) detail.set(group);
  };
  const askCloseAll = async (node: ViewRef | undefined) => {
    const session = snapshot().session;
    if (await place(node)) closeAllSession.set(session);
  };
  const closeAll = async () => {
    const session = closeAllSession();
    if (session === null || closing()) return;
    closing.set(true);
    error.set("");
    try {
      await connections.close(session, null);
      closeAllSession.set(null);
      await refresh();
    } catch (failure) {
      error.set(reason(failure));
    } finally {
      closing.set(false);
    }
  };
  const closeSelected = async () => {
    const chosen = selection();
    if (!chosen) return;
    try {
      await connections.close(snapshot().session, chosen.row.id);
      selection.set(undefined);
      await refresh();
    } catch (failure) {
      error.set(reason(failure));
    }
  };

  const pickPolicy = (app: string, policy: AppPolicy | undefined) => {
    const next = { ...drafts() };
    if (policy) next[app] = policy;
    else delete next[app];
    drafts.set(next);
  };

  const compact = () => size().width > 0 && size().width <= 680;

  function Stat(props: { label: MessageKey; value: number }) {
    return (
      <View class="items-start gap-0.5">
        <Text class="text-caption leading-[1.25] text-muted-foreground">{t(props.label)}</Text>
        <Text class="text-heading leading-[1.25] font-semibold tabular-nums text-foreground">{props.value}</Text>
      </View>
    );
  }

  function HeadCell(props: { text: MessageKey; class: string; end?: boolean }) {
    return (
      <View class={`min-w-0 px-3 ${props.class}`}>
        <Text class={`truncate text-caption font-medium text-muted-foreground ${props.end ? "text-right" : ""}`}>
          {t(props.text)}
        </Text>
      </View>
    );
  }

  /** `titled` shows the whole text on hover, for the columns long enough to be cut off. */
  function Cell(props: { text: string; class: string; textClass?: string; titled?: boolean }) {
    return (
      <View class={`min-w-0 px-3 ${props.class}`}>
        <Text
          class={`truncate text-body tabular-nums ${props.textClass ?? "text-foreground"}`}
          tooltip={props.titled ? tip(props.text) : undefined}
        >
          {props.text}
        </Text>
      </View>
    );
  }

  function Empty() {
    return (
      <View class="items-center gap-3 px-4 py-16">
        <Icon name="network" class="size-6 tint-muted-foreground" />
        <Text class="text-body text-muted-foreground">{emptyText()}</Text>
      </View>
    );
  }

  function AppRow(props: { group: Group }) {
    const name = () => props.group.app || t("connections.unknownApp");
    const open = () => showConnections(props.group.app);
    let trigger: ViewRef | undefined;
    return (
      <Press
        accessibilityLabel={`${name()} · ${t("connections.count")}`}
        onPress={open}
        class="h-12 flex-row items-center border-b border-line hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
      >
        <View class="group/name w-[32%] min-w-0 flex-row items-center gap-2.5 px-3">
          <AppIcon path={props.group.path} />
          <View class="min-w-0 flex-1">
            <Text
              class="truncate text-body leading-[18px] font-medium text-foreground group-hover/name:text-accent-text"
              tooltip={tip(name())}
            >
              {name()}
            </Text>
            <If when={!props.group.rows.length}>
              <Text class="truncate text-caption leading-4 text-muted-foreground">
                {t("connections.noActiveConnections")}
              </Text>
            </If>
            <If when={props.group.rows.length && props.group.exe && props.group.exe !== props.group.app}>
              <Text class="truncate text-caption leading-4 text-muted-foreground" tooltip={tip(props.group.exe)}>
                {props.group.exe}
              </Text>
            </If>
          </View>
        </View>
        <Cell text={String(props.group.rows.length)} class="w-[15%]" />
        <Cell text={`${bytes(props.group.downloadSpeed)}/s`} class="w-[20%]" textClass="text-accent-text" />
        <Cell text={`${bytes(props.group.uploadSpeed)}/s`} class="w-[18%]" />
        <View class="w-[15%] min-w-0 flex-row px-3">
          <View ref={(node: ViewRef) => (trigger = node)}>
            <Press
              accessibilityLabel={`${name()} · ${t("connections.netPolicy")}`}
              accessibilityState={{ expanded: detail()?.app === props.group.app }}
              onPress={() => void openPolicy(props.group, trigger)}
              class="group/policy min-h-7 flex-row items-center gap-2 rounded-control px-1.5 py-[3px] enabled:hover:bg-hover"
            >
              <Text class="text-caption text-foreground group-hover/policy:text-accent-text">
                {t(POLICY_SHORT[savedPolicy(props.group.app)])}
              </Text>
              <Icon name="chevronDown" class="size-3.5 tint-foreground" />
            </Press>
          </View>
        </View>
      </Press>
    );
  }

  function ConnectionLine(props: { row: ConnectionRow }) {
    const closed = () => status() === "closed";
    return (
      <Press
        accessibilityLabel={`${t("connections.detailTitle")} · ${host(props.row)}`}
        accessibilityState={{ pressed: selection()?.row.id === props.row.id }}
        onPress={() => selection.set({ session: snapshot().session, row: props.row })}
        class={`h-10 flex-row items-center border-b border-line focus-visible:outline-2 focus-visible:outline-ring ${selection()?.row.id === props.row.id ? "bg-selected" : "hover:bg-hover"}`}
      >
        <Cell text={host(props.row)} class="w-1/4" titled />
        <Cell text={bytes(props.row.download)} class="w-[13%]" textClass="text-right text-foreground" />
        <Cell text={bytes(props.row.upload)} class="w-[13%]" textClass="text-right text-foreground" />
        <Cell
          text={`${bytes(closed() ? 0 : props.row.downloadSpeed)}/s`}
          class="w-[14%]"
          textClass="text-right text-foreground"
        />
        <Cell
          text={`${bytes(closed() ? 0 : props.row.uploadSpeed)}/s`}
          class="w-[14%]"
          textClass="text-right text-foreground"
        />
        <Cell text={chainOf(props.row)} class="w-[21%]" titled />
      </Press>
    );
  }

  function AppsTable() {
    return (
      <View class="min-h-0 flex-1">
        <View class="h-8 flex-row items-center border-b border-line">
          <HeadCell text="connections.apps" class="w-[32%]" />
          <HeadCell text="connections.count" class="w-[15%]" />
          <HeadCell text="connections.downloadSpeed" class="w-[20%]" />
          <HeadCell text="connections.uploadSpeed" class="w-[18%]" />
          <HeadCell text="connections.policy" class="w-[15%]" />
        </View>
        <If when={filteredGroups().length} else={<Empty />}>
          <List
            each={filteredGroups()}
            keyExtractor={(group: Group) => group.app || "\0"}
            estimatedItemSize={APP_ROW}
            class="min-h-0 flex-1"
          >
            {group => <AppRow group={group()} />}
          </List>
        </If>
      </View>
    );
  }

  function ConnectionTable() {
    const width = () => Math.max(tableSize().width, TABLE_MIN_WIDTH);
    return (
      <View class="min-h-0 flex-1" onLayout={event => tableSize.set(event.bounds.size)}>
        <Scroll horizontal class="min-h-0 flex-1">
          <View class="h-full" style={{ width: width() }}>
            <View class="h-8 flex-row items-center border-b border-line">
              <HeadCell text="connections.host" class="w-1/4" />
              <HeadCell text="connections.downloaded" class="w-[13%]" end />
              <HeadCell text="connections.uploaded" class="w-[13%]" end />
              <HeadCell text="connections.downloadSpeed" class="w-[14%]" end />
              <HeadCell text="connections.uploadSpeed" class="w-[14%]" end />
              <HeadCell text="connections.chain" class="w-[21%]" />
            </View>
            <If when={filteredRows().length} else={<Empty />}>
              <List
                each={filteredRows()}
                keyExtractor={(row: ConnectionRow) => row.id}
                estimatedItemSize={ROW}
                class="min-h-0 flex-1"
              >
                {row => <ConnectionLine row={row()} />}
              </List>
            </If>
          </View>
        </Scroll>
      </View>
    );
  }

  function StatusChoice(props: { value: "active" | "closed"; count: number }) {
    const on = () => status() === props.value;
    return (
      <Press
        accessibilityState={{ pressed: on() }}
        onPress={() => status.set(props.value)}
        class={`h-[26px] flex-row items-center gap-2 rounded-control px-[11px] ${on() ? "bg-seg-active" : "enabled:hover:bg-hover"}`}
      >
        <Text class={`text-body ${on() ? "font-semibold text-accent-text" : "text-foreground"}`}>
          {t(props.value === "active" ? "connections.active" : "connections.closed")}
        </Text>
        <Text class={`text-body tabular-nums ${on() ? "font-semibold text-accent-text" : "text-foreground"}`}>
          {props.count}
        </Text>
      </Press>
    );
  }

  function ViewTools() {
    let closeButton: ViewRef | undefined;
    const app = () => connectionApp() || t("connections.unknownApp");
    return (
      <View class="flex-row flex-wrap items-center gap-3">
        <If when={connectionApp() !== null}>
          <Press
            accessibilityLabel={`${t("connections.filterAll")} · ${app()}`}
            onPress={() => connectionApp.set(null)}
            class={`min-h-7 ${compact() ? "max-w-[120px]" : "max-w-[160px]"} flex-row items-center gap-2 rounded-field bg-selected px-[7px] py-1`}
          >
            <Icon name="appWindow" class="size-3.5 tint-accent-text" />
            <Text class="min-w-0 shrink truncate text-caption text-accent-text" tooltip={tip(app())}>
              {app()}
            </Text>
            <Icon name="close" class="size-[13px] tint-accent-text" />
          </Press>
        </If>
        <View class="h-8 flex-row items-center gap-[3px] rounded-field bg-seg-bg p-[3px]">
          <StatusChoice value="active" count={scopedActive().length} />
          <StatusChoice value="closed" count={scopedClosed().length} />
        </View>
        <If when={connectionApp() === null}>
          <View ref={(node: ViewRef) => (closeButton = node)}>
            <Press
              disabled={closing() || !snapshot().active.length}
              onPress={() => void askCloseAll(closeButton)}
              class="group/close min-h-8 flex-row items-center gap-2 rounded-field border border-border px-2.5 py-1 enabled:hover:border-selected-border enabled:hover:bg-hover disabled:opacity-50"
            >
              <Icon name="close" class="size-[15px] tint-foreground group-hover/close:tint-accent-text" />
              <Text class="text-caption text-foreground group-hover/close:text-accent-text">
                {t("connections.closeAll")}
              </Text>
            </Press>
          </View>
        </If>
      </View>
    );
  }

  function CloseAllConfirm() {
    return (
      <View class="gap-3">
        <Text class="text-body font-semibold text-foreground">{t("connections.closeAllConnections")}</Text>
        <Text class="text-body text-muted-foreground">{t("connections.activeDownloadsAndRequestsWill")}</Text>
        <View class="flex-row justify-end gap-2">
          <Press
            onPress={() => closeAllSession.set(null)}
            class="h-8 justify-center rounded-field border border-border px-3 enabled:hover:bg-hover"
          >
            <Text class="text-body text-foreground">{t("common.cancel")}</Text>
          </Press>
          <Press
            disabled={closing()}
            onPress={() => void closeAll()}
            class="h-8 justify-center rounded-field border border-border px-3 enabled:hover:bg-hover disabled:opacity-50"
          >
            <Text class="text-body text-foreground">{t("connections.closeAll")}</Text>
          </Press>
        </View>
      </View>
    );
  }

  return (
    <View
      class="min-h-0 flex-1"
      ref={(node: ViewRef) => (page = node)}
      onLayout={event => {
        const next = event.bounds.size;
        const before = untracked(size);
        if (before.width && (before.width !== next.width || before.height !== next.height)) dismiss();
        size.set(next);
      }}
    >
      <View class="flex-row flex-wrap items-center gap-4 border-b border-line pb-3">
        <SegmentedControl
          value={section()}
          label={t("connections.processTitle")}
          options={[
            { value: "apps", label: t("connections.apps") },
            { value: "connections", label: t("connections.count") },
            { value: "rules", label: t("nav.rules") },
          ]}
          onChange={value => changeSection(value as Section)}
        />
        <View class={`flex-row items-center ${compact() ? "basis-full gap-[18px]" : "ml-auto gap-4"}`}>
          <Stat label="connections.statApps" value={groups().length} />
          <Stat label="connections.statConns" value={totalConnections()} />
          <Stat label="connections.statRules" value={Object.keys(appPolicies()).length} />
        </View>
      </View>

      <If when={section() !== "rules"} else={<RulesView />}>
        <View class="min-h-0 flex-1">
          <If when={error() || loadError() || snapshot().error}>
            <Text role="alert" class="mx-4 mt-2 text-body text-danger">
              {tx(error() || loadError() || snapshot().error || "")}
            </Text>
          </If>
          <If when={search().error}>
            <Text role="alert" class="mx-4 mt-2 text-body text-danger">
              {t("connections.invalidRegex")}
            </Text>
          </If>
          <View class="flex-row flex-wrap items-center gap-3 py-3">
            <SearchField
              class={`min-w-[180px] grow ${compact() ? "basis-[240px]" : "basis-0"}`}
              value={query()}
              label={t("connections.filterConnections")}
              placeholder={t("connections.searchHostProcessOrChain")}
              options={options()}
              onOptions={options.set}
              invalid={search().error}
              onChange={query.set}
            />
            <If when={section() === "apps"} else={<ViewTools />}>
              <SelectMenu
                value={filter()}
                label={t("connections.filterAll")}
                options={[
                  { value: "all", label: t("connections.filterAll") },
                  { value: "configured", label: t("connections.filterConfigured") },
                  { value: "proxy", label: t("connections.proxyLabel") },
                  { value: "direct", label: t("connections.directLabel") },
                  { value: "block", label: t("connections.blockLabel") },
                ]}
                class="w-[180px] min-w-0"
                onChange={value => filter.set(value as Filter)}
              />
            </If>
          </View>
          <If when={section() === "apps"} else={<ConnectionTable />}>
            <AppsTable />
          </If>
        </View>
      </If>

      <View ref={(node: ViewRef) => (anchor = node)} class="pointer-events-none absolute" style={box()} />
      <If when={detail()}>
        <Popover
          open
          anchor={anchor}
          placement="bottom"
          align="end"
          offset={8}
          margin={12}
          accessibilityLabel={t("connections.appDetails")}
          onOpenChange={event => {
            if (!event.open) detail.set(null);
          }}
          popupClass="w-[340px] rounded-card bg-background p-4 shadow-hover dark:shadow-hover-dark"
        >
          <PolicyPanel
            group={detailGroup()!}
            saved={savedPolicy(detail()?.app ?? "")}
            draft={drafts()[detail()?.app ?? ""]}
            onPick={pickPolicy}
            onClose={() => detail.set(null)}
            onSaved={refresh}
            onError={message => error.set(message)}
          />
        </Popover>
      </If>
      <If when={closeAllSession() !== null}>
        <Popover
          open
          anchor={anchor}
          placement="bottom"
          align="end"
          offset={8}
          margin={12}
          accessibilityLabel={t("connections.closeAllConnections")}
          onOpenChange={event => {
            if (!event.open) closeAllSession.set(null);
          }}
          popupClass="w-[340px] rounded-card bg-background p-4 shadow-hover dark:shadow-hover-dark"
        >
          <CloseAllConfirm />
        </Popover>
      </If>
      <ConnectionDetails
        selection={selection()}
        active={snapshot().running && snapshot().active.some(row => row.id === selection()?.row.id)}
        chain={selection() ? chainOf(selection()!.row) : ""}
        onClose={() => selection.set(undefined)}
        onDisconnect={() => void closeSelected()}
      />
    </View>
  );
}
