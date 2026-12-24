// pages/logs: the core's log beside what the client did, filtered, searched, copied and saved.
import { cleanup, computed, effect, Scroll, signal, Text, untracked, View, Clipboard, List, type ListRef } from "nsh";
import { Button as Press, Dialog } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { writeFile } from "fs/promises";
import { connectionSearch, type SearchOptions } from "../../../src/lib/connection-search.ts";
import { filterLogs, logEntries, redactLog, type LogEntry } from "../../../src/lib/log-viewer.ts";
import { t, tx } from "../i18n.ts";
import { activity } from "../stores/activity.ts";
import { coreLogs, logsError, logsLoading, refreshLogs, renderLogLine } from "../stores/logs.ts";
import { HelpTip } from "../ui/HelpTip.tsx";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { SearchField } from "../ui/SearchField.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { tip } from "../ui/tip.tsx";

const ROW = 28;
const HEADER = 32;
/** The columns beside the message: time, level, source, the gaps and the side padding. */
const FIXED_COLUMNS = 400;

const levelColor = (level: LogEntry["level"]) =>
  level === "ERROR"
    ? "text-danger"
    : level === "WARN"
      ? "text-warn"
      : level === "DEBUG" || level === "TRACE"
        ? "text-muted-foreground"
        : "text-foreground";

const sourceLabel = (row: LogEntry) =>
  row.source === "tun" ? "TUN" : t(row.source === "client" ? "logs.client" : "logs.core");

export function Logs() {
  const query = signal("");
  const options = signal<SearchOptions>({ caseSensitive: false, wholeWord: false, regex: false });
  const level = signal("all");
  const source = signal("all");
  const paused = signal(false);
  const frozen = signal<LogEntry[]>([]);
  const follow = signal(true);
  const feedback = signal("");
  const sharing = signal(false);
  const selected = signal<LogEntry | null>(null);
  const viewport = signal({ width: 0, height: 0 });
  let list: ListRef | undefined;

  // Read the core's log while this page is on screen.
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async () => {
    await refreshLogs();
    if (!stopped) timer = setTimeout(() => void poll(), 1000);
  };
  void poll();
  cleanup(() => {
    stopped = true;
    clearTimeout(timer);
  });

  const search = computed(() => connectionSearch(query(), options()));
  const current = computed(() => logEntries(activity(), coreLogs(), renderLogLine));
  const entries = () => (paused() ? frozen() : current());
  const filtered = computed(() => filterLogs(entries(), query(), level(), source(), options()));
  // One width for every row, estimated from the text (wide characters count twice), so the columns
  // line up without measuring the rows.
  const messageWidth = computed(() =>
    filtered().reduce(
      (widest, row) => Math.max(widest, row.message.replace(/[^\x00-\x7F]/g, "xx").length * 8 + 16),
      640
    )
  );
  const tableWidth = () => Math.max(viewport().width, messageWidth() + FIXED_COLUMNS);

  const bottom = () => {
    follow.set(true);
    list?.scrollToEnd({ animated: false });
  };

  // A changed filter shows its results from the top.
  let filters = "";
  effect(() => {
    const next = JSON.stringify([query(), level(), source(), options()]);
    const changed = filters !== "" && next !== filters;
    filters = next;
    if (!changed) return;
    untracked(() => {
      feedback.set("");
      follow.set(filtered().length * ROW <= viewport().height - HEADER);
      list?.scrollToOffset({ offset: 0, animated: false });
    });
  });

  const pause = () => {
    if (!paused()) frozen.set(current());
    paused.set(!paused());
    feedback.set("");
  };
  const reset = () => {
    query.set("");
    level.set("all");
    source.set("all");
    options.set({ caseSensitive: false, wholeWord: false, regex: false });
  };
  const copy = async (row?: LogEntry) => {
    if (sharing()) return;
    sharing.set(true);
    try {
      const rows = row ? [row] : filtered();
      const outcome = await Clipboard.writeText(rows.map(item => item.text).join("\n"));
      feedback.set(outcome === "failed" ? "logs.copyFailed" : "logs.copySuccess");
    } catch {
      feedback.set("logs.copyFailed");
    } finally {
      sharing.set(false);
    }
  };
  const save = async () => {
    try {
      const content =
        filtered()
          .map(row => row.text)
          .join("\n") + "\n";
      const path = await FileDialog.saveFile({
        fileName: `ClashNova-${new Date().toISOString().replace(/[:.]/g, "-")}.log`,
      });
      if (!path) return;
      await writeFile(path, content);
      feedback.set("nsh.logsSaved");
    } catch {
      feedback.set("logs.exportFailed");
    }
  };

  const levels = () => [
    { value: "all", label: t("logs.allLevels") },
    ...["ERROR", "WARN", "INFO", "DEBUG", "TRACE"].map(value => ({ value, label: value })),
  ];
  const sources = () => [
    { value: "all", label: t("logs.allSources") },
    { value: "client", label: t("logs.client") },
    { value: "core", label: t("logs.core") },
    { value: "tun", label: "TUN" },
  ];

  return (
    <View class="min-h-0 flex-1" accessibilityLabel={t("logs.activityLogs")}>
      <View class="flex-row flex-wrap items-center gap-2.5 border-b border-line pb-3">
        <SearchField
          class="min-w-[220px] max-w-[460px] shrink grow basis-[300px] max-[951px]:basis-[260px]"
          value={query()}
          label={t("logs.search")}
          placeholder={t("logs.search")}
          options={options()}
          onOptions={options.set}
          invalid={search().error}
          divided
          onChange={query.set}
        />
        <View class="ml-auto flex-row gap-2">
          <SelectMenu
            value={level()}
            label={t("logs.level")}
            options={levels()}
            class="min-w-[110px]"
            onChange={level.set}
          />
          <SelectMenu
            value={source()}
            label={t("logs.source")}
            options={sources()}
            class="min-w-[110px]"
            onChange={source.set}
          />
        </View>
        <View class="ml-auto flex-row items-center gap-[3px]">
          <ToolButton
            icon={paused() ? "play" : "pause"}
            label={t(paused() ? "logs.resume" : "logs.pause")}
            selected={paused()}
            onPress={pause}
          />
          <Press
            disabled={logsLoading()}
            accessibilityLabel={t("logs.refresh")}
            tooltip={tip(t("logs.refresh"))}
            onPress={() => void refreshLogs()}
            class="group h-8 w-8 items-center justify-center rounded-control enabled:hover:bg-hover disabled:opacity-50"
          >
            <If
              when={logsLoading()}
              else={<Icon name="refresh" class="size-4 tint-muted-foreground group-hover:tint-foreground" />}
            >
              <Spinner icon="refresh" class="size-4 tint-muted-foreground" />
            </If>
          </Press>
          <View class="mx-1 h-[17px] w-px bg-line" />
          <ToolButton
            icon="copy"
            label={t("logs.copy")}
            disabled={!filtered().length || sharing()}
            onPress={() => void copy()}
          />
          <ToolButton
            icon="download"
            label={t("logs.export")}
            disabled={!filtered().length}
            onPress={() => void save()}
          />
        </View>
      </View>

      <If when={logsError()}>
        <ErrorBar
          text={`${t("logs.readFailed")} · ${redactLog(tx(logsError()))}`}
          action={t("logs.retry")}
          disabled={logsLoading()}
          onPress={() => void refreshLogs()}
        />
      </If>
      <If when={search().error}>
        <ErrorBar
          text={t("connections.invalidRegex")}
          action={t("connections.regex")}
          icon="close"
          onPress={() => options.set({ ...options(), regex: false })}
        />
      </If>

      <View class="min-h-0 flex-1" onLayout={event => viewport.set(event.bounds.size)}>
        <If
          when={filtered().length}
          else={
            <View class="flex-1 items-center justify-center gap-3 p-[25px]">
              <If when={entries().length}>
                <Icon name="search" class="size-[25px] tint-muted-foreground" />
              </If>
              <Text class="text-body text-muted-foreground">
                {t(entries().length ? "logs.filteredEmpty" : "logs.empty")}
              </Text>
              <If when={entries().length}>
                <Press
                  onPress={reset}
                  class="h-8 justify-center rounded-field border border-border px-3 text-body text-strong enabled:hover:bg-hover"
                >
                  <Text>{t("logs.resetFilters")}</Text>
                </Press>
              </If>
            </View>
          }
        >
          <Scroll horizontal class="min-h-0 flex-1">
            <View class="h-full" style={{ width: tableWidth() }}>
              <View
                accessibilityElementsHidden
                class="h-8 flex-row items-center gap-2.5 border-b border-line bg-surface px-3.5"
              >
                <Text class="w-[190px] text-caption text-muted-foreground">{t("logs.time")}</Text>
                <Text class="w-16 text-caption text-muted-foreground">{t("logs.level")}</Text>
                <Text class="flex-1 text-caption text-muted-foreground">{t("logs.message")}</Text>
                <Text class="w-[88px] text-caption text-muted-foreground">{t("logs.source")}</Text>
              </View>
              <List
                each={filtered()}
                ref={node => (list = node)}
                keyExtractor={row => row.id}
                estimatedItemSize={ROW}
                initialScrollAtEnd
                maintainVisibleContentPosition={follow() ? { autoscrollToBottomThreshold: 32 } : undefined}
                onScroll={event => follow.set(event.contentSize.height - event.size.height - event.offset.y < 32)}
                class="min-h-0 flex-1"
              >
                {row => (
                  <Press
                    accessibilityLabel={row().text}
                    onPress={() => {
                      feedback.set("");
                      selected.set(row());
                    }}
                    class="h-7 flex-row items-center gap-2.5 px-3.5 hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <Text class="w-[190px] font-mono text-caption tabular-nums text-muted-foreground truncate">
                      {row().time || "—"}
                    </Text>
                    <Text class={`w-16 font-mono text-caption font-[650] ${levelColor(row().level)}`}>
                      {row().level}
                    </Text>
                    {/* The message can be selected and copied, as in the original. */}
                    <View selectable class="min-w-0 flex-1">
                      <Text class="truncate font-mono text-body text-foreground" tooltip={tip(row().text)}>
                        {row().message}
                      </Text>
                    </View>
                    <Text class="w-[88px] truncate text-caption text-muted-foreground">{sourceLabel(row())}</Text>
                  </Press>
                )}
              </List>
            </View>
          </Scroll>
        </If>
      </View>

      <View class="min-h-[43px] flex-row flex-wrap items-center gap-2 border-t border-line pt-1.5">
        <View class="flex-row items-center gap-[7px]">
          <View class={`size-1.5 rounded-full ${paused() ? "bg-warn" : logsError() ? "bg-danger" : "bg-success"}`} />
          <Text class="text-caption text-muted-foreground">
            {t(paused() ? "logs.paused" : logsError() ? "logs.readFailed" : "logs.live")}
          </Text>
          <Text class="ml-[5px] text-caption tabular-nums text-muted-foreground">
            {t("logs.shown", { count: filtered().length, total: entries().length })}
          </Text>
          <HelpTip text={t("logs.windowHint")} />
        </View>
        <If when={feedback()}>
          <Text role="status" class="min-w-0 truncate text-caption text-muted-foreground">
            {tx(feedback())}
          </Text>
        </If>
        <View class="ml-auto flex-row items-center gap-[3px]">
          <Press
            accessibilityState={{ pressed: follow() }}
            onPress={() => (follow() ? follow.set(false) : bottom())}
            class={`h-8 flex-row items-center gap-[5px] rounded-control px-2 ${follow() ? "bg-selected" : "enabled:hover:bg-hover"}`}
          >
            <If when={follow()}>
              <Icon name="check" class="size-3.5 tint-accent-text" />
            </If>
            <Text class={`text-caption ${follow() ? "text-accent-text" : "text-muted-foreground"}`}>
              {t("logs.followLatest")}
            </Text>
          </Press>
          <ToolButton icon="chevronsDown" label={t("logs.scrollBottom")} onPress={bottom} />
        </View>
      </View>

      <LogDetail
        row={selected()}
        feedback={feedback()}
        sharing={sharing()}
        onCopy={copy}
        onClose={() => selected.set(null)}
      />
    </View>
  );
}

function ToolButton(props: {
  icon: IconName;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Press
      disabled={props.disabled}
      accessibilityLabel={props.label}
      accessibilityState={{ pressed: !!props.selected }}
      tooltip={tip(props.label)}
      onPress={() => props.onPress()}
      class={`group h-8 w-8 items-center justify-center rounded-control disabled:opacity-50 ${props.selected ? "bg-selected" : "enabled:hover:bg-hover"}`}
    >
      <Icon
        name={props.icon}
        class={`size-4 ${props.selected ? "tint-accent-text" : "tint-muted-foreground group-hover:tint-foreground"}`}
      />
    </Press>
  );
}

function ErrorBar(props: { text: string; action: string; icon?: IconName; disabled?: boolean; onPress: () => void }) {
  return (
    <View role="alert" class="flex-row items-center gap-2.5 bg-danger-bg px-3 py-2">
      <Text class="min-w-0 flex-1 text-caption text-danger">{props.text}</Text>
      <Press
        disabled={props.disabled}
        onPress={() => props.onPress()}
        class="h-7 flex-row items-center gap-1.5 rounded-field border border-border bg-background px-2.5 disabled:opacity-50"
      >
        <If when={props.icon}>
          <Icon name={props.icon!} class="size-3.5 tint-strong" />
        </If>
        <Text class="text-caption text-strong">{props.action}</Text>
      </Press>
    </View>
  );
}

function LogDetail(props: {
  row: LogEntry | null;
  feedback: string;
  sharing: boolean;
  onCopy: (row: LogEntry) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={!!props.row}
      animation="none"
      autoFocus={false}
      accessibilityLabel={t("logs.detail")}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      backdropClass="bg-transparent"
      class="m-auto max-h-[90%] w-[680px] rounded-card border border-border bg-background p-[18px] shadow-popover dark:shadow-popover-dark"
    >
      <View class="flex-row items-center justify-between gap-2.5">
        <Text role="header" class="text-title font-semibold text-foreground">
          {t("logs.detail")}
        </Text>
        <Press
          accessibilityLabel={t("common.close")}
          onPress={() => props.onClose()}
          class="size-8 items-center justify-center rounded-control enabled:hover:bg-hover"
        >
          <Icon name="close" class="size-[17px] tint-muted-foreground" />
        </Press>
      </View>
      <View class="mt-2 flex-row items-center gap-2.5">
        <Text class="text-caption tabular-nums text-muted-foreground">{props.row?.time || "—"}</Text>
        <Text class="text-caption text-muted-foreground">{props.row?.level ?? ""}</Text>
        <Text class="text-caption text-muted-foreground">{props.row ? sourceLabel(props.row) : ""}</Text>
      </View>
      <Scroll class="my-4 max-h-[340px]">
        <View selectable>
          <Text class="font-mono text-body leading-[1.7] text-foreground">{props.row?.message ?? ""}</Text>
        </View>
      </Scroll>
      <View class="flex-row items-center justify-between gap-2.5 border-t border-line pt-3">
        <Text role="status" class="min-w-0 flex-1 text-caption text-muted-foreground">
          {props.feedback ? tx(props.feedback) : t("logs.exportHint")}
        </Text>
        <Press
          disabled={props.sharing}
          onPress={() => props.row && props.onCopy(props.row)}
          class="h-8 flex-row items-center gap-1.5 rounded-field border border-border bg-background px-2.5 enabled:hover:bg-hover disabled:opacity-50"
        >
          <Icon name="copy" class="size-[15px] tint-strong" />
          <Text class="text-caption text-strong">{t("logs.copyLine")}</Text>
        </Press>
      </View>
    </Dialog>
  );
}
