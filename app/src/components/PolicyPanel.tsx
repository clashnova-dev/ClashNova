// The policy popover of pages/connections: what one application has open, and which way its
// traffic goes. Picking only drafts; "save policy" writes it.
import { signal, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import type { AppPolicy, ApplicationGroup } from "../../../src/lib/app-policies.ts";
import { formatBytes as bytes } from "../../../src/lib/bytes.ts";
import type { ConnectionRow } from "../../../src/lib/connection-details.ts";
import type { MessageKey } from "../../../src/i18n/index.ts";
import { t } from "../i18n.ts";
import { setAppPolicy } from "../stores/connection.ts";
import { HelpTip } from "../ui/HelpTip.tsx";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { AppIcon } from "./AppIcon.tsx";

const POLICIES: { value: AppPolicy; icon: IconName; label: MessageKey; desc: MessageKey }[] = [
  { value: "inherit", icon: "route", label: "connections.inheritLabel", desc: "connections.inheritDesc" },
  { value: "proxy", icon: "shieldCheck", label: "connections.proxyLabel", desc: "connections.proxyDesc" },
  { value: "direct", icon: "arrowUpRight", label: "connections.directLabel", desc: "connections.directDesc" },
  { value: "block", icon: "ban", label: "connections.blockLabel", desc: "connections.blockDesc" },
];

export const POLICY_SHORT: Record<AppPolicy, MessageKey> = {
  inherit: "connections.inheritShort",
  proxy: "connections.proxyShort",
  direct: "connections.directLabel",
  block: "connections.blockShort",
};

export function PolicyPanel(props: {
  group: ApplicationGroup<ConnectionRow>;
  saved: AppPolicy;
  /** The picked policy not yet saved, kept by the page while the popover is closed. */
  draft: AppPolicy | undefined;
  onPick: (app: string, policy: AppPolicy | undefined) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const saving = signal(false);
  const outcome = signal<"connections.applied" | "connections.applyFailed" | "">("");
  const app = () => props.group.app;
  const name = () => app() || t("connections.unknownApp");
  const picked = () => props.draft ?? props.saved;
  const dirty = () => props.draft !== undefined && props.draft !== props.saved;

  async function save() {
    const target = app();
    const policy = props.draft;
    if (saving() || !dirty() || !target || !policy) return;
    saving.set(true);
    outcome.set("");
    try {
      await setAppPolicy(target, policy);
      props.onPick(target, undefined);
      outcome.set("connections.applied");
      await props.onSaved();
    } catch (error) {
      outcome.set("connections.applyFailed");
      props.onError(error instanceof Error ? error.message : String(error));
    } finally {
      saving.set(false);
    }
  }

  return (
    <View>
      <View class="mb-3 flex-row items-center justify-between gap-3">
        <View class="min-w-0 flex-1 flex-row items-center gap-[9px]">
          <AppIcon path={props.group.path} />
          <View class="min-w-0 flex-1">
            <Text role="header" class="truncate text-body font-semibold text-foreground">
              {name()}
            </Text>
            <Text class="truncate text-caption text-muted-foreground">{props.group.exe}</Text>
          </View>
        </View>
        <Press
          accessibilityLabel={t("common.close")}
          onPress={() => props.onClose()}
          class="size-[26px] items-center justify-center rounded-control enabled:hover:bg-hover"
        >
          <Icon name="close" class="size-[19px] tint-muted-foreground" />
        </Press>
      </View>
      <View class="mb-3.5 flex-row items-center gap-5 border-b border-line pb-3">
        <View class="flex-row items-baseline gap-1.5">
          <Text class="text-caption text-muted-foreground">{t("connections.activeConns")}</Text>
          <Text class="text-caption font-semibold tabular-nums text-foreground">{props.group.rows.length}</Text>
        </View>
        <View class="flex-row items-baseline gap-1.5">
          <Text class="text-caption text-muted-foreground">{t("connections.totalTraffic")}</Text>
          <Text class="text-caption font-semibold tabular-nums text-foreground">
            {bytes(props.group.download + props.group.upload)}
          </Text>
        </View>
      </View>
      <Text class="mb-1.5 text-caption font-medium text-muted-foreground">{t("connections.netPolicy")}</Text>
      <If when={!app()}>
        <View class="mb-2 flex-row items-start gap-1.5">
          <Icon name="info" class="mt-px size-3.5 tint-muted-foreground" />
          <Text class="min-w-0 flex-1 text-caption text-muted-foreground">{t("connections.unknownPolicyHint")}</Text>
        </View>
      </If>
      <View class="gap-0.5">
        <Each of={POLICIES} key={option => option.value}>
          {option => {
            const on = () => picked() === option().value;
            return (
              <View
                class={`flex-row items-center gap-1 rounded-control pr-2 ${on() ? "bg-selected" : "hover:bg-hover"}`}
              >
                <Press
                  disabled={saving() || !app()}
                  accessibilityLabel={t(option().label)}
                  accessibilityState={{ pressed: on() }}
                  onPress={() => props.onPick(app(), option().value)}
                  class="min-h-10 min-w-0 flex-1 flex-row items-center gap-2.5 rounded-control p-2 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Icon
                    name={option().icon}
                    class={`size-[18px] ${on() ? "tint-accent-text" : "tint-muted-foreground"}`}
                  />
                  <Text class={`min-w-0 flex-1 text-body font-medium ${on() ? "text-accent-text" : "text-foreground"}`}>
                    {t(option().label)}
                  </Text>
                  <View class="w-4">
                    <If when={on()}>
                      <Icon name="check" class="size-4 tint-accent-text" />
                    </If>
                  </View>
                </Press>
                <HelpTip text={t(option().desc)} />
              </View>
            );
          }}
        </Each>
      </View>
      <View class="mt-3 flex-row items-center justify-end gap-2.5 border-t border-line pt-3">
        <If when={outcome()}>
          <Text
            role="status"
            class={`min-w-0 flex-1 truncate text-caption ${outcome() === "connections.applied" ? "text-success" : "text-danger"}`}
          >
            {t(outcome() as MessageKey)}
          </Text>
        </If>
        <If
          when={app()}
          else={
            <Press
              onPress={() => props.onClose()}
              class="min-h-[30px] justify-center rounded-control border border-border px-2.5 py-[5px] enabled:hover:bg-hover"
            >
              <Text class="text-caption leading-[18px] text-foreground">{t("common.close")}</Text>
            </Press>
          }
        >
          <Press
            disabled={saving() || !dirty()}
            onPress={() => void save()}
            class="min-h-[30px] justify-center rounded-control bg-primary px-2.5 py-[5px] enabled:hover:bg-primary-hover disabled:bg-seg-bg"
          >
            <Text
              class={`text-caption leading-[18px] font-medium ${saving() || !dirty() ? "text-muted-foreground" : "text-primary-foreground"}`}
            >
              {t(saving() ? "connections.generating" : "connections.savePolicy")}
            </Text>
          </Press>
        </If>
      </View>
    </View>
  );
}
