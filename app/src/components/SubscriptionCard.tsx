// components/SubscriptionCard.vue with the footer the subscriptions page gives an added one.
import { Text, View } from "nsh";
import { ContextMenu, MenuItem } from "nsh/base";
import { formatBytes } from "../../../src/lib/bytes.ts";
import { subscriptionHost, trafficPercent, usedTraffic } from "../../../src/lib/subscription-info.ts";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { locale, t } from "../i18n.ts";
import { activeId, busy, refreshProfile, removeProfile, selectProfile } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";

function formatDate(value: string | number, time = false): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString(locale(), {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        ...(time ? { hour: "2-digit", minute: "2-digit" } : {}),
      });
}

function Meta(props: { label: string; value: string; danger?: boolean }) {
  return (
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-body text-muted-foreground">{props.label}</Text>
      <Text class={`truncate text-body font-semibold ${props.danger ? "text-danger" : "text-foreground"}`}>
        {props.value}
      </Text>
    </View>
  );
}

/** What a secondary press on a card offers. */
function CardAction(props: { label: string; danger?: boolean; disabled?: boolean; onSelect: () => void }) {
  return (
    <MenuItem
      destructive={props.danger}
      disabled={props.disabled}
      onSelect={() => props.onSelect()}
      class={`min-h-[34px] justify-center rounded-control px-3 py-2 text-body disabled:opacity-50 ${
        props.danger
          ? "text-danger hover:bg-danger-bg hover:text-danger focus:bg-danger-bg focus:text-danger"
          : "text-foreground hover:bg-hover hover:text-foreground focus:bg-hover focus:text-foreground disabled:text-muted-foreground"
      }`}
    >
      <Text class="text-body">{props.label}</Text>
    </MenuItem>
  );
}

export function SubscriptionCard(props: {
  profile: ExternalProfile;
  onShare: () => void;
  onEditInfo: () => void;
  onEditSource: () => void;
  onEditNodes: () => void;
}) {
  const profile = () => props.profile;
  const selected = () => activeId() === profile().id;
  const usage = () => profile().usage;
  const subtitle = () =>
    [profile().url ? t("subscriptions.remote") : t("subscriptions.localFile"), subscriptionHost(profile().url)]
      .filter(Boolean)
      .join(" · ");
  const usageLabel = () => {
    const used = usedTraffic(usage());
    const total = usage()?.total;
    return `${used === undefined ? "—" : formatBytes(used)} / ${Number.isSafeInteger(total) && total! > 0 ? formatBytes(total!) : t("common.notProvided")}`;
  };
  const percent = () => trafficPercent(usage()) ?? 0;
  const expiry = () => {
    const expire = usage()?.expire;
    return Number.isSafeInteger(expire) && expire! > 0 && expire! <= 8640000000000 ? expire! * 1000 : undefined;
  };
  const expired = () => expiry() !== undefined && expiry()! <= Date.now();
  const expiryLabel = () =>
    expiry() === undefined
      ? t("common.notProvided")
      : formatDate(expiry()!) + (expired() ? ` · ${t("subscriptions.expired")}` : "");

  const card = () => (
    <View
      accessibilityLabel={profile().name + (selected() ? t("subscriptions.currentSuffix") : "")}
      class={`min-h-[190px] flex-1 gap-2.5 rounded-card border p-3.5 ${selected() ? "border-primary bg-selected" : "border-transparent bg-surface"}`}
    >
      <View class="flex-row items-center gap-2.5">
        <View class="size-9 items-center justify-center rounded-field bg-background">
          <Icon name="link" class={`size-[18px] ${selected() ? "tint-accent-text" : "tint-pill-text"}`} />
        </View>
        <View class="min-w-0 flex-1">
          <Text class="truncate text-title font-[650] leading-[1.35] text-foreground">{profile().name}</Text>
          <Text class="truncate text-body leading-4 text-muted-foreground">{subtitle()}</Text>
        </View>
        <If when={selected()}>
          <View class="rounded-full bg-selected px-[9px] py-0.5">
            <Text class="text-body font-semibold leading-[18px] text-accent-text">{t("common.inUse")}</Text>
          </View>
        </If>
      </View>
      <View>
        <View class="flex-row flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
          <Text class="text-body text-muted-foreground">{t("subscriptions.usedTraffic")}</Text>
          <Text class="text-body font-semibold text-foreground">{usageLabel()}</Text>
        </View>
        <View
          role="progressbar"
          accessibilityLabel={t("common.trafficUsage")}
          class="h-1.5 overflow-hidden rounded-full bg-seg-bg"
        >
          <View class={`h-full ${percent() >= 100 ? "bg-danger" : "bg-primary"}`} style={{ width: `${percent()}%` }} />
        </View>
      </View>
      <View class="flex-row gap-2.5">
        <Meta label={t("subscriptions.expiresAt")} value={expiryLabel()} danger={expired()} />
        <Meta
          label={t("subscriptions.updatedAt")}
          value={profile().updatedAt ? formatDate(profile().updatedAt, true) : "—"}
        />
      </View>
      <View class="mt-auto flex-row items-center gap-2">
        <Button
          label={selected() ? t("subscriptions.enabled") : t("subscriptions.useSubscription")}
          disabled={busy() || selected()}
          class={`h-9 flex-1 ${selected() ? "border-transparent bg-selected text-accent-text disabled:opacity-100" : ""}`}
          onPress={() => selectProfile(profile())}
        />
        <If when={profile().url || profile().sourceRaw}>
          <Button
            variant="icon"
            large
            icon="refresh"
            disabled={busy()}
            accessibilityLabel={t("subscriptions.updateNamed", { name: profile().name })}
            onPress={() => refreshProfile(profile())}
          />
        </If>
        <If when={profile().url}>
          <Button
            variant="icon"
            large
            icon="qrCode"
            disabled={busy()}
            accessibilityLabel={t("subscriptions.shareSubscription")}
            onPress={props.onShare}
          />
        </If>
        <Button
          variant="icon"
          large
          icon="trash"
          disabled={busy()}
          iconClass="size-4 group-hover:tint-danger"
          class="enabled:hover:border-danger-border enabled:hover:bg-danger-bg"
          accessibilityLabel={t("subscriptions.removeNamed", { name: profile().name })}
          onPress={() => removeProfile(profile())}
        />
      </View>
    </View>
  );

  return (
    <ContextMenu
      class="min-w-0"
      popupClass="min-w-[184px] rounded-field border border-line bg-background p-1.5 shadow-hover dark:shadow-hover-dark"
      trigger={card()}
    >
      <CardAction
        label={t("subscriptions.useSubscription")}
        disabled={busy() || selected()}
        onSelect={() => selectProfile(profile())}
      />
      <If when={profile().url}>
        <CardAction label={t("subscriptions.shareSubscription")} onSelect={props.onShare} />
      </If>
      <CardAction label={t("subscriptions.editInfoTitle")} onSelect={props.onEditInfo} />
      <CardAction label={t("subscriptions.editTitle")} onSelect={props.onEditSource} />
      <CardAction label={t("subscriptions.editNodesTitle")} onSelect={props.onEditNodes} />
      <If when={profile().url || profile().sourceRaw}>
        <CardAction
          label={t("subscriptions.updateSubscription")}
          disabled={busy()}
          onSelect={() => refreshProfile(profile())}
        />
      </If>
      <CardAction
        label={t("subscriptions.removeSubscription")}
        danger
        disabled={busy()}
        onSelect={() => removeProfile(profile())}
      />
    </ContextMenu>
  );
}
