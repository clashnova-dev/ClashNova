// lib/pages/subscriptions_page.dart. Account plans are not ported: the released app has accounts off.
import { Clipboard, safeAreaInsets, Scroll, signal, View } from "nsh";
import { AppDialog } from "../components/AppDialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { IconButton, Page } from "../components/Page.tsx";
import { showSnackBar } from "../components/SnackBar.tsx";
import { Spinner } from "../components/Spinner.tsx";
import { TextField } from "../components/TextField.tsx";
import { EmptyState, FilledButton, Gap, OutlinedButton, Panel, Pill } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { validateUri } from "../services/http.ts";
import { lanHost } from "../services/lan.ts";
import { scan } from "../services/scan.ts";
import { ensureLan } from "../stores/lan.ts";
import { LanSyncSheet } from "./LanSyncSheet.tsx";
import {
  addSubscription,
  currentSub,
  externalSubs,
  refreshErrors,
  refreshingSubs,
  refreshSubscription,
  removeSubscription,
  setActiveSub,
  subKey,
  type ExternalSub,
} from "../stores/subscriptions.ts";

function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return t("time.justNow");
  if (minutes < 60) return t("time.minutesAgo", { n: minutes });
  if (minutes < 60 * 24) return t("time.hoursAgo", { n: Math.floor(minutes / 60) });
  return t("time.daysAgo", { n: Math.floor(minutes / (60 * 24)) });
}

function accepted(address: string): string | null {
  try {
    validateUri(address);
    return address;
  } catch {
    return null;
  }
}

/** `subscriptionLinkFromQr`: an http(s) link, or a wrapper such as clash://install-config?url=… */
function subscriptionLink(code: string): string | null {
  const text = code.trim();
  if (!text) return null;
  if (accepted(text)) return text;
  let nested: string | null = null;
  try {
    nested = new URL(text).searchParams.get("url");
  } catch {
    return null;
  }
  return nested === null ? null : accepted(nested);
}

function copy(text: string) {
  void Clipboard.writeText(text);
}

function SubscriptionCard(props: { sub: ExternalSub }) {
  const key = () => subKey(props.sub);
  const active = () => currentSub()?.url === props.sub.url;
  const refreshing = () => refreshingSubs().includes(key());
  const failure = () => refreshErrors()[key()];
  const count = () => props.sub.outbounds.length;
  const healthy = () => count() > 0 && !failure();
  const meta = () => {
    if (refreshing()) return t("subs.refreshing");
    const at = props.sub.updatedAt;
    const parts = [t("subs.nodeCount", { n: count() })];
    if (at !== null) parts.push(t("subs.updatedAt", { ago: ago(at) }));
    return parts.join(" · ");
  };
  const select = () => {
    if (!active()) void setActiveSub(key());
  };
  return (
    <Panel selected={active()} onPress={select}>
      <View role="button" accessibilityState={{ selected: active() }} onPress={select}>
        <View class="flex-row items-center">
          <Label class="flex-1 truncate text-foreground" text={props.sub.name} size={14} weight="600" />
          <If when={count() > 0}>
            <Pill label={String(count())} tone="brand" />
          </If>
        </View>
        <Gap height={4} />
        <Label class="truncate text-muted-foreground" text={props.sub.url} size={12} />
        <Gap height={4} />
        <View class="flex-row items-center">
          <If
            when={refreshing()}
            else={
              <Icon
                name={healthy() ? "circleCheck" : "circleAlert"}
                size={14}
                class={healthy() ? "tint-good" : "tint-fair"}
              />
            }
          >
            <Spinner size={12} />
          </If>
          <Gap width={6} />
          <Label class="flex-1 text-muted-foreground" text={meta()} size={12} />
        </View>
        <If when={failure()}>
          <Label class="text-fair" text={failure()!} size={12} />
        </If>
      </View>
      <Gap height={10} />
      <View class="flex-row items-center">
        <If when={active()}>
          <Pill label={t("common.current")} tone="brand" />
        </If>
        <View class="flex-1" />
        <IconButton
          icon="refreshCw"
          size={18}
          tint="tint-primary"
          label={t("subs.refreshNodes")}
          onPress={() => void refreshSubscription(key())}
        />
        <IconButton icon="copy" size={18} tint="tint-muted-foreground" label={t("common.copy")} onPress={() => copy(props.sub.url)} />
        <IconButton
          icon="trash2"
          size={18}
          tint="tint-bad"
          label={t("common.delete")}
          onPress={() => void removeSubscription(props.sub)}
        />
      </View>
    </Panel>
  );
}

/** Material's extended floating action button. */
function AddButton(props: { onPress: () => void }) {
  const insets = safeAreaInsets();
  return (
    <View
      role="button"
      onPress={() => props.onPress()}
      class="absolute flex-row items-center rounded-full bg-primary active:opacity-90"
      style={{ right: 16, bottom: insets().bottom + 16, height: 56, paddingLeft: 16, paddingRight: 20, gap: 8 }}
    >
      <Icon name="plus" class="tint-primary-foreground" />
      <Label class="text-primary-foreground" text={t("subs.add")} size={14} weight="500" spacing={0.1} />
    </View>
  );
}

export function SubscriptionsPage() {
  const insets = safeAreaInsets();
  const adding = signal(false);
  const name = signal("");
  const url = signal("");

  const startAdding = () => {
    name.set("");
    url.set("");
    adding.set(true);
  };
  const add = () => {
    const [title, address] = [name(), url()];
    adding.set(false);
    if (address.trim()) void addSubscription(title, address);
  };
  const scanLink = async () => {
    const link = await scan(
      { title: t("subs.scan"), hint: t("subs.scanHint"), denied: t("subs.cameraDenied"), failed: t("subs.scanFailed") },
      subscriptionLink
    );
    if (link) url.set(link);
  };
  const syncing = signal(false);
  const openSync = async () => {
    try {
      await ensureLan();
    } catch {
      showSnackBar(t("lan.syncFailed"));
      return;
    }
    void lanHost.scan().catch(() => {});
    syncing.set(true);
  };
  const paste = async () => {
    // A refused paste prompt leaves the field as it was.
    const text = (await Clipboard.readText().catch(() => "")).trim();
    if (text) url.set(text);
  };

  return (
    <Page
      title={t("subs.title")}
      back
      actions={<IconButton icon="share2" label={t("lan.sync")} onPress={() => void openSync()} />}
    >
      <View class="flex-1">
        <If when={externalSubs().length > 0} else={<EmptyState title={t("subs.empty")} hint={t("subs.emptyHint")} />}>
          <Scroll class="flex-1">
            <View style={{ padding: 20, paddingBottom: 96 + insets().bottom }}>
              <View style={{ paddingTop: 8, paddingBottom: 10 }}>
                <Label class="text-muted-foreground" text={t("subs.custom")} size={13} weight="600" />
              </View>
              <Each of={externalSubs()}>
                {sub => (
                  <View style={{ marginBottom: 10 }}>
                    <SubscriptionCard sub={sub()} />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </If>
        <AddButton onPress={startAdding} />
      </View>

      <AppDialog
        open={adding()}
        title={t("subs.add")}
        subtitle={t("subs.formats")}
        onClose={() => adding.set(false)}
        actions={
          <>
            <View class="flex-1">
              <OutlinedButton label={t("common.cancel")} onPress={() => adding.set(false)} />
            </View>
            <View class="flex-1">
              <FilledButton label={t("common.add")} onPress={add} />
            </View>
          </>
        }
      >
        <TextField label={t("subs.nameOptional")} floating icon="tag" value={name()} onChange={name.set} />
        <Gap height={14} />
        <TextField
          label={t("subs.url")}
          floating
          icon="link"
          placeholder="https://…"
          keyboardType="url"
          multiline
          value={url()}
          onChange={url.set}
          suffix={<IconButton icon="clipboard" size={18} tint="tint-primary" label={t("common.paste")} onPress={() => void paste()} />}
        />
        <Gap height={14} />
        <OutlinedButton label={t("subs.scan")} icon="scanQrCode" onPress={() => void scanLink()} />
      </AppDialog>

      <LanSyncSheet open={syncing()} onClose={() => syncing.set(false)} />
    </Page>
  );
}
