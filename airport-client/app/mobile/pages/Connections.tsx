// lib/pages/connections_page.dart: the tunnel's open connections.
import { computed, List, safeAreaInsets, View } from "nsh";
import { Label } from "../components/Label.tsx";
import { IconButton, Page } from "../components/Page.tsx";
import { EmptyState, Gap } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { formatBytes, formatRate } from "../stores/app.ts";
import { closeConnection, connections, type Connection } from "../stores/tunnel.ts";

export function ConnectionsPage() {
  const insets = safeAreaInsets();
  // The open ones; once all have closed, the closed ones stay on screen.
  const list = computed(() => {
    const live = connections().filter(connection => connection.closedAt === null);
    return live.length ? live : connections();
  });

  return (
    <Page title={t("conn.title")} back>
      <If when={list().length > 0} else={<EmptyState title={t("conn.empty")} hint={t("conn.emptyHint")} />}>
        <List
          each={list()}
          keyExtractor={connection => connection.id}
          estimatedItemSize={88}
          separator={() => <View style={{ height: 8 }} />}
          contentStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 20 + insets().bottom }}
          style={{ flex: 1 }}
        >
          {connection => <Tile connection={connection()} />}
        </List>
      </If>
    </Page>
  );
}

function Tile(props: { connection: Connection }) {
  const target = () => props.connection.domain || props.connection.destination || "—";
  const meta = () =>
    [props.connection.network.toUpperCase(), props.connection.outbound, props.connection.rule]
      .filter(Boolean)
      .join(" · ");
  const traffic = () => {
    const connection = props.connection;
    const total = t("conn.total", { bytes: formatBytes(connection.uploadTotal + connection.downloadTotal) });
    return `↑ ${formatRate(connection.uploadSpeed)}   ↓ ${formatRate(connection.downloadSpeed)}   ${total}`;
  };

  return (
    <View class="flex-row items-center bg-card" style={{ padding: 14, borderRadius: 12 }}>
      <View class="flex-1">
        <Label class="truncate text-foreground" text={target()} weight="600" />
        <If when={meta()}>
          <Gap height={2} />
          <Label class="truncate text-muted-foreground" text={meta()} size={12} />
        </If>
        <Gap height={4} />
        <Label class="text-muted-foreground" text={traffic()} size={11} />
      </View>
      <IconButton
        icon="x"
        size={18}
        tint="tint-bad"
        label={t("conn.close")}
        onPress={() => void closeConnection(props.connection.id)}
      />
    </View>
  );
}
