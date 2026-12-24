// components/UnlockCheck.vue: which AI, streaming and regional services the node reaches.
import { Image, signal, Text, View, windowSize } from "nsh";
import { Button as Press } from "nsh/base";
import type { Text as Copy } from "../../../../src/i18n/index.ts";
import { services, type ServiceResult, type ServiceStatus } from "../../../../src/lib/quality-services.ts";
import { t, tx } from "../../i18n.ts";
import { selectedNodeName } from "../../stores/nodes.ts";
import { Button } from "../../ui/Button.tsx";
import { HelpTip } from "../../ui/HelpTip.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { unlockLogos } from "./unlock-logos.ts";

type Group = "all" | "ai" | "streaming" | "other";
type Service = (typeof services)[number];

const statusKeys = {
  available: "unlock.available",
  partial: "unlock.partial",
  region_blocked: "unlock.regionBlocked",
  unreachable: "unlock.unreachable",
  unknown: "unlock.unknown",
} as const;

const statusColors: Record<ServiceStatus | "pending", { box: string; text: string }> = {
  available: { box: "bg-success-bg", text: "text-success" },
  partial: { box: "bg-warn-bg", text: "text-warn" },
  region_blocked: { box: "bg-danger-bg", text: "text-danger" },
  unreachable: { box: "bg-danger-bg", text: "text-danger" },
  unknown: { box: "bg-pill-bg", text: "text-pill-text" },
  pending: { box: "bg-pill-bg", text: "text-pill-text" },
};

const filters = [
  { id: "all", label: "unlock.all" },
  { id: "ai", label: "unlock.ai" },
  { id: "streaming", label: "unlock.streaming" },
  { id: "other", label: "unlock.other" },
] as const;

export function UnlockCheck(props: {
  disabled: boolean;
  checking: boolean;
  report: ServiceResult[] | undefined;
  error: Copy;
  onCancel: () => void;
  onCheck: (ids: string[]) => Promise<void>;
}) {
  const filter = signal<Group>("all");
  /** The services of the run in flight, whose retry icons turn. */
  const running = signal<string[]>([]);
  const filtered = () => (filter() === "all" ? services : services.filter(service => service.group === filter()));
  const ran = () => !!props.report?.length;
  const result = (id: string) => props.report?.find(item => item.serviceId === id);
  const narrow = () => windowSize().width <= 980;

  async function run(ids: string[]) {
    if (props.checking || props.disabled) return;
    running.set(ids);
    try {
      await props.onCheck(ids);
    } finally {
      running.set([]);
    }
  }

  return (
    <View accessibilityLabel={t("unlock.title")} class="border-t border-line pt-5">
      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-row items-center">
          <Text class="text-title font-[650] text-foreground" role="header">
            {t("unlock.title")}
          </Text>
          <HelpTip text={t("unlock.subtitle")} />
        </View>
        <If
          when={props.checking}
          else={
            <Button
              variant="primary"
              class="shrink-0 px-4"
              icon="refresh"
              label={t(ran() ? "unlock.again" : "unlock.start")}
              disabled={props.disabled}
              onPress={() => void run(filtered().map(service => service.id))}
            />
          }
        >
          <Button class="shrink-0 px-4" label={t("quality.cancel")} onPress={props.onCancel} />
        </If>
      </View>
      <View class={`mt-3.5 min-w-0 gap-3 ${narrow() ? "items-start" : "flex-row items-center justify-between"}`}>
        <View role="group" accessibilityLabel={t("unlock.title")} class="flex-row flex-wrap gap-1">
          <Each of={filters}>
            {item => {
              const chosen = () => filter() === item().id;
              return (
                <Press
                  accessibilityLabel={t(item().label)}
                  accessibilityState={{ pressed: chosen() }}
                  onPress={() => filter.set(item().id)}
                  class={`min-h-[30px] items-center justify-center rounded-field px-3 py-1 focus-visible:outline-3 focus-visible:outline-ring ${chosen() ? "bg-pill-bg" : ""}`}
                >
                  <Text class={`text-body ${chosen() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                    {t(item().label)}
                  </Text>
                </Press>
              );
            }}
          </Each>
        </View>
        <Text class={`min-w-0 text-body text-muted-foreground ${narrow() ? "" : "truncate"}`}>
          {t("unlock.currentNode", { name: selectedNodeName() })}
        </Text>
      </View>
      <View class="mt-3.5 grid grid-cols-3 gap-3">
        <Each of={filtered()} key={(service: Service) => service.id}>
          {service => {
            const status = () => result(service().id)?.status ?? "pending";
            const label = () => {
              const found = result(service().id);
              const text = t(found ? statusKeys[found.status] : "unlock.pending");
              return found?.region ? `${text} · ${found.region}` : text;
            };
            return (
              <View class="min-w-0 rounded-field bg-surface px-3.5 pb-4 pt-3.5">
                <View class="flex-row items-center justify-between gap-3">
                  <Image src={unlockLogos[service().id]} class="size-7 shrink-0 object-contain" />
                  <Press
                    disabled={props.disabled}
                    accessibilityLabel={t("unlock.retry", { name: t(service().name) })}
                    onPress={() => void run([service().id])}
                    class="group size-7 items-center justify-center rounded-field enabled:hover:bg-hover disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring"
                  >
                    <If
                      when={running().includes(service().id)}
                      else={<Icon name="refresh" class="size-[15px] tint-muted-foreground" />}
                    >
                      <Spinner icon="refresh" class="size-[15px] tint-muted-foreground" />
                    </If>
                  </Press>
                </View>
                <Text class="mt-3.5 truncate text-body font-semibold text-foreground">{t(service().name)}</Text>
                <View class={`mt-2 max-w-full self-start rounded-field px-2 py-0.5 ${statusColors[status()].box}`}>
                  <Text class={`truncate text-body font-semibold ${statusColors[status()].text}`}>{label()}</Text>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
      <If when={props.error}>
        <Text role="alert" class="mt-3 text-body text-danger">
          {tx(props.error)}
        </Text>
      </If>
    </View>
  );
}
