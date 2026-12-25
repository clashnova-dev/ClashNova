// pages/subscriptions/index.vue.
import { signal, Text, View } from "nsh";
import { AddSubscriptionDialog } from "../components/AddSubscriptionDialog.tsx";
import { LanSyncDialog } from "../components/lan/LanSyncDialog.tsx";
import { ProfileEditor } from "../components/ProfileEditor.tsx";
import { ProfileInfoDialog } from "../components/ProfileInfoDialog.tsx";
import { ProfileNodesDialog } from "../components/ProfileNodesDialog.tsx";
import { ShareDialog } from "../components/ShareDialog.tsx";
import { SubscriptionCard } from "../components/SubscriptionCard.tsx";
import { t } from "../i18n.ts";
import { confirm } from "../stores/confirmation.ts";
import { profiles } from "../stores/subscriptions.ts";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { Button } from "../ui/Button.tsx";

export function Subscriptions() {
  const adding = signal(false);
  const syncing = signal(false);
  const sharing = signal<{ url: string; name: string } | null>(null);
  // One editing dialog at a time, over the profile as it was when it opened.
  const editing = signal<{ view: "info" | "source" | "nodes"; profile: ExternalProfile } | null>(null);
  const edit = (view: "info" | "source" | "nodes", profile: ExternalProfile) => editing.set({ view, profile });
  const done = () => editing.set(null);
  const opened = (view: "info" | "source" | "nodes") => (editing()?.view === view ? editing()!.profile : undefined);

  // A shared address hands over the whole subscription, so it is asked about first.
  async function share(profile: ExternalProfile) {
    const approved = await confirm({
      title: "confirmation.exposeTitle",
      body: "confirmation.exposeBody",
      confirmLabel: "subscriptions.shareSubscription",
    });
    if (approved && profiles().some(item => item.url === profile.url))
      sharing.set({ url: profile.url, name: profile.name });
  }

  return (
    <View class="gap-4">
      <View class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
        <View class="flex-row items-baseline gap-2.5">
          <Text class="text-title font-[650] text-foreground" role="header">
            {t("subscriptions.mySubscriptions")}
          </Text>
          <Text class="text-body text-muted-foreground">{t("subscriptions.count", { count: profiles().length })}</Text>
        </View>
        <View class="flex-row items-center gap-2">
          <Button icon="navShare" label={t("lan.sync")} onPress={() => syncing.set(true)} />
          <Button variant="primary" icon="plus" label={t("subscriptions.add")} onPress={() => adding.set(true)} />
        </View>
      </View>
      <If
        when={profiles().length}
        else={<Text class="py-5 text-body text-muted-foreground">{t("subscriptions.pasteASubscriptionUrlOr")}</Text>}
      >
        <View class="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
          <Each of={profiles()} key={(profile: ExternalProfile) => profile.id}>
            {profile => (
              <SubscriptionCard
                profile={profile()}
                onShare={() => share(profile())}
                onEditInfo={() => edit("info", profile())}
                onEditSource={() => edit("source", profile())}
                onEditNodes={() => edit("nodes", profile())}
              />
            )}
          </Each>
        </View>
      </If>
      <AddSubscriptionDialog open={adding()} onClose={() => adding.set(false)} />
      <ShareDialog target={sharing()} onClose={() => sharing.set(null)} />
      <If when={opened("info")}>
        <ProfileInfoDialog profile={opened("info")!} onClose={done} />
      </If>
      <If when={opened("source")}>
        <ProfileEditor profile={opened("source")!} onClose={done} />
      </If>
      <If when={opened("nodes")}>
        <ProfileNodesDialog
          profile={opened("nodes")!}
          onAdvanced={() => edit("source", opened("nodes")!)}
          onClose={done}
        />
      </If>
      <If when={syncing()}>
        <LanSyncDialog onClose={() => syncing.set(false)} />
      </If>
    </View>
  );
}
