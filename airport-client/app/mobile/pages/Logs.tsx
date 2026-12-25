// lib/pages/logs_page.dart: the core's log, newest first.
import { computed, List, platform, safeAreaInsets, View } from "nsh";
import { Label } from "../components/Label.tsx";
import { Page } from "../components/Page.tsx";
import { EmptyState, Gap } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { logs } from "../stores/logs.ts";

// Panic, fatal and error are red; warnings amber; information green; the rest gray.
const dot = (level: number) => (level <= 2 ? "bg-bad" : level === 3 ? "bg-fair" : level === 4 ? "bg-good" : "bg-muted-foreground");

// iOS has no family of that name, so the Flutter app shows the system font there.
const family = platform.os === "android" ? { fontFamily: "monospace" } : {};

const ansi = /\x1B\[[0-9;]*m/g;

export function LogsPage() {
  const insets = safeAreaInsets();
  const newestFirst = computed(() => [...logs()].reverse());

  return (
    <Page title={t("logs.title")} back>
      <If when={newestFirst().length > 0} else={<EmptyState title={t("logs.empty")} hint={t("logs.emptyHint")} />}>
        <List
          each={newestFirst()}
          keyExtractor={entry => String(entry.id)}
          estimatedItemSize={29}
          separator={() => <View class="bg-line" style={{ height: 1, marginVertical: 5.5 }} />}
          contentStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 20 + insets().bottom }}
          style={{ flex: 1 }}
        >
          {entry => (
            <View class="flex-row">
              <View class={`rounded-full ${dot(entry().level)}`} style={{ width: 7, height: 7, marginTop: 5 }} />
              <Gap width={10} />
              <View class="flex-1">
                <Label class="text-foreground" text={entry().message.replace(ansi, "")} size={12} height={1.4} style={family} />
              </View>
            </View>
          )}
        </List>
      </If>
    </Page>
  );
}
