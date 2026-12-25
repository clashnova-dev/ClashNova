// components/ConnectionDetails.vue: everything the core knows about one connection.
import { computed, linkedSignal, Scroll, Text, View, windowSize } from "nsh";
import { Button as Press, Dialog } from "nsh/base";
import { formatBytes as bytes } from "../../../src/lib/bytes.ts";
import {
  connectionEndpoint,
  type ConnectionRow,
  type ConnectionSelection,
} from "../../../src/lib/connection-details.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { locale, t } from "../i18n.ts";
import { Icon } from "../ui/Icon.tsx";

type Field = { label: MessageKey; value: string };

const startedAt = (row: ConnectionRow) => {
  const value = new Date(row.start);
  return Number.isNaN(value.getTime())
    ? row.start || "—"
    : value.toLocaleString(locale(), {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
};

/** The inbound type with the transport, such as Tun(tcp). */
const kindOf = (row: ConnectionRow) => {
  const { type, network } = row.metadata;
  return type && network ? `${type}(${network})` : type || network?.toUpperCase() || "—";
};

const hostOf = (row: ConnectionRow) =>
  connectionEndpoint(row.metadata.host || row.metadata.destinationIP, row.metadata.destinationPort);

const general = (row: ConnectionRow, active: boolean): Field[] => [
  { label: "connections.detailStatus", value: t(active ? "connections.active" : "connections.closed") },
  { label: "connections.host", value: hostOf(row) },
  { label: "connections.detailType", value: kindOf(row) },
  { label: "connections.detailInbound", value: row.metadata.type || "—" },
  { label: "connections.detailNetwork", value: row.metadata.network || "—" },
  { label: "connections.detailId", value: row.id || "—" },
  { label: "connections.detailProcess", value: row.metadata.processPath || "—" },
  { label: "connections.detailStarted", value: startedAt(row) },
  {
    label: "connections.detailSource",
    value: connectionEndpoint(row.metadata.sourceIP || "", row.metadata.sourcePort),
  },
  {
    label: "connections.detailDestination",
    value: connectionEndpoint(row.metadata.destinationIP, row.metadata.destinationPort),
  },
  { label: "connections.downloaded", value: bytes(row.download) },
  { label: "connections.uploaded", value: bytes(row.upload) },
  { label: "connections.downloadSpeed", value: `${bytes(active ? row.downloadSpeed : 0)}/s` },
  { label: "connections.uploadSpeed", value: `${bytes(active ? row.uploadSpeed : 0)}/s` },
];

function Section(props: { title: MessageKey; fields: Field[] }) {
  return (
    <View>
      <Text class="mb-2 mt-3 text-caption font-semibold text-muted-foreground">{t(props.title)}</Text>
      <View
        class="items-baseline py-0.5"
        style={{ display: "grid", gridTemplateColumns: "max-content 1fr", columnGap: 14, rowGap: 9.5 }}
      >
        <Each of={props.fields} key={(field: Field) => field.label}>
          {field => (
            <>
              <Text class="text-body text-muted-foreground">{t(field().label)}</Text>
              <View selectable class="min-w-0">
                <Text class="text-body tabular-nums text-foreground">{field().value}</Text>
              </View>
            </>
          )}
        </Each>
      </View>
    </View>
  );
}

export function ConnectionDetails(props: {
  selection: ConnectionSelection | undefined;
  active: boolean;
  chain: string;
  onClose: () => void;
  onDisconnect: () => void;
}) {
  const row = () => props.selection?.row;
  const id = computed(() => row()?.id ?? "");
  // Each connection opens with its raw data folded away.
  const raw = linkedSignal<boolean>(() => {
    id();
    return false;
  });
  return (
    <Dialog
      open={!!props.selection}
      animation="none"
      autoFocus={false}
      accessibilityLabel={t("connections.detailTitle")}
      onOpenChange={event => {
        if (!event.open) props.onClose();
      }}
      backdropClass="bg-overlay"
      class="m-auto w-[360px] rounded-card bg-background shadow-hover dark:shadow-hover-dark"
      style={{ maxHeight: windowSize().height - 48 }}
    >
      <If when={row()}>
        <Scroll class="min-h-0 shrink">
          <View class="p-4">
            <View class="mb-2.5 flex-row items-center gap-2.5">
              <Text class="min-w-0 flex-1 truncate text-body font-semibold text-foreground">{hostOf(row()!)}</Text>
              <Press
                accessibilityLabel={t("common.close")}
                onPress={() => props.onClose()}
                class="size-[26px] items-center justify-center rounded-control enabled:hover:bg-hover"
              >
                <Icon name="close" class="size-4 tint-muted-foreground" />
              </Press>
            </View>
            <Section title="connections.detailGeneral" fields={general(row()!, props.active)} />
            <Section
              title="connections.detailRouting"
              fields={[
                { label: "connections.chain", value: props.chain || "—" },
                { label: "connections.detailRule", value: row()!.rule || "—" },
                { label: "connections.detailRulePayload", value: row()!.rulePayload || "—" },
              ]}
            />
            <Press
              accessibilityState={{ expanded: raw() }}
              onPress={() => raw.set(!raw())}
              class="mt-3 flex-row items-center gap-1.5 self-start"
            >
              <Icon name={raw() ? "chevronDown" : "chevronRight"} class="size-3.5 tint-muted-foreground" />
              <Text class="text-caption text-muted-foreground">{t("connections.detailRaw")}</Text>
            </Press>
            <If when={raw()}>
              <Scroll class="mt-2 max-h-40 rounded-control bg-seg-bg">
                <View selectable class="p-2">
                  <Text class="font-mono text-caption leading-[1.45] text-foreground">
                    {JSON.stringify(row(), null, 2)}
                  </Text>
                </View>
              </Scroll>
            </If>
            <View class="mt-4 flex-row justify-center">
              <Press
                disabled={!props.active}
                onPress={() => props.onDisconnect()}
                class="min-h-[34px] justify-center rounded-field bg-primary px-[30px] py-[7px] enabled:hover:bg-primary-hover disabled:bg-seg-bg"
              >
                <Text
                  class={`text-body font-medium ${props.active ? "text-primary-foreground" : "text-muted-foreground"}`}
                >
                  {t("connections.closeConnection")}
                </Text>
              </Press>
            </View>
          </View>
        </Scroll>
      </If>
    </Dialog>
  );
}
