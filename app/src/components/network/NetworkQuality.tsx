// components/NetworkQuality.vue: the figures of the node in use, where it exits, what the privacy
// check saw, which services it reaches, and the runs made on this page.
import { batch, effect, signal, Text, untracked, View } from "nsh";
import { Button as Press, Checkbox } from "nsh/base";
import type { Text as Copy } from "../../../../src/i18n/index.ts";
import type { ExitInfo } from "../../../../src/lib/exit-info-cache.ts";
import { latencyStats, maskIp, qualityScores } from "../../../../src/lib/network-quality.ts";
import type { PrivacyTone } from "../../../../src/lib/privacy-check.ts";
import { services, type ServiceStatus } from "../../../../src/lib/quality-services.ts";
import type { NetworkQualityState } from "../../hooks/useNetworkQuality.ts";
import { locale, t, tx } from "../../i18n.ts";
import { system } from "../../native.ts";
import { exportQualityReport } from "../../services/quality-report.ts";
import { connected, connectionMode, phase } from "../../stores/core.ts";
import { rawProfile, selectedNode, selectedNodeName } from "../../stores/nodes.ts";
import { routeMode } from "../../stores/preferences.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { UnlockCheck } from "./UnlockCheck.tsx";

export type PrivacyRow = { label: string; text: Copy; tone: PrivacyTone };

const statusKeys = {
  available: "unlock.available",
  partial: "unlock.partial",
  region_blocked: "unlock.regionBlocked",
  unreachable: "unlock.unreachable",
  unknown: "unlock.unknown",
} as const;

const statusKey = (status?: ServiceStatus) => (status ? statusKeys[status] : "unlock.pending");

const display = (value: number | null | undefined, suffix = "") =>
  value == null ? "—" : `${Number(value.toFixed(1))}${suffix}`;

const verdict = (tone: PrivacyTone) =>
  t(tone === "bad" ? "quality.risk" : tone === "ok" ? "quality.observed" : "quality.unconfirmed");

const Note = (props: { text: string; status?: boolean }) => (
  <Text role={props.status ? "status" : undefined} class="mt-2 text-caption leading-[1.65] text-muted-foreground">
    {props.text}
  </Text>
);

const Heading = (props: { text: string }) => (
  <Text class="text-body font-bold text-foreground" role="header">
    {props.text}
  </Text>
);

export function NetworkQuality(props: {
  quality: NetworkQualityState;
  checkHealth: () => Promise<void>;
  cancelHealth: () => void;
  healthBusy: boolean;
  privacy: PrivacyRow[];
  onSecurity: () => void;
}) {
  const quality = props.quality;
  const stats = () => latencyStats(quality.current()?.samples || []);
  const scores = () => qualityScores(quality.current());
  const showIp = signal(false);
  const ipLoading = signal(false);
  const ipError = signal("");
  const ip = signal<ExitInfo | undefined>(undefined);
  const exporting = signal(false);
  const exportStatus = signal<"" | "quality.exported" | "quality.exportFailed">("");
  const methodOpen = signal(false);
  let ipGeneration = 0;

  // Another node, mode or route leaves by another address.
  effect(() => {
    phase();
    selectedNode();
    quality.currentId();
    connectionMode();
    routeMode();
    rawProfile();
    untracked(() => {
      ipGeneration++;
      batch(() => {
        ip.set(undefined);
        ipError.set("");
        ipLoading.set(false);
      });
    });
  });

  const occupied = () => quality.running() || quality.blocked() || props.healthBusy || ipLoading();

  async function refreshIp() {
    if (untracked(ipLoading) || untracked(quality.blocked)) return;
    const ticket = ++ipGeneration;
    const viaProxy = untracked(connected);
    batch(() => {
      ipLoading.set(true);
      ipError.set("");
    });
    try {
      const value = await system.exitInfo(viaProxy);
      if (ticket === ipGeneration && value.viaProxy === viaProxy) ip.set(value);
    } catch (failure) {
      if (ticket === ipGeneration) ipError.set(String(failure));
    } finally {
      if (ticket === ipGeneration) ipLoading.set(false);
    }
  }

  function cancelAll() {
    quality.cancel();
    props.cancelHealth();
    ipGeneration++;
    ipLoading.set(false);
  }

  async function fullCheck() {
    const id = quality.currentId();
    if (occupied() || !id) return;
    await Promise.allSettled([props.checkHealth(), refreshIp(), quality.run([id], quality.includeSpeed())]);
  }

  async function checkServices(ids: string[]) {
    const id = quality.currentId();
    if (id && !occupied()) await quality.runServices(id, ids);
  }

  async function exportReport() {
    if (exporting()) return;
    exporting.set(true);
    exportStatus.set("");
    try {
      const current = quality.current();
      const exit = ip();
      // The address is masked even while the page shows it in full.
      const saved = await exportQualityReport({
        title: t("quality.tab"),
        subtitle: `${selectedNodeName()} · ${current?.checkedAt ? new Date(current.checkedAt).toLocaleString(locale()) : t("check.notRun")}`,
        metrics: [
          { label: t("quality.overall"), value: display(scores().overall) },
          {
            label: `${t("quality.availability")} (${scores().observed}/${services.length})`,
            value: display(scores().availability),
          },
          { label: t("speed.ping"), value: display(stats().latency, " ms") },
        ],
        sections: [
          {
            title: t("quality.connection"),
            columns: 2,
            lines: [
              `${t("quality.jitter")}: ${display(stats().jitter, " ms")}`,
              `${t("quality.failure")}: ${display(stats().failure, "%")}`,
              `${t("speed.download")}: ${display(current?.download, " Mbps")}`,
              `${t("speed.upload")}: ${display(current?.upload, " Mbps")}`,
            ],
          },
          {
            title: t("quality.ipTitle"),
            lines: [
              `${t("check.exitIp")}: ${maskIp(exit?.ip || "")} · ${exit?.country || "—"}`,
              `${t("quality.source")}: ${exit?.source || "—"} · ${exit?.checkedAt || "—"}`,
              `${t("quality.reputation")}: ${t("quality.unassessed")}`,
            ],
          },
          { title: t("check.privacy"), lines: props.privacy.map(item => `${item.label}: ${verdict(item.tone)}`) },
          {
            title: t("quality.availability"),
            columns: 2,
            lines: services.map(
              service =>
                `${t(service.name)}: ${t(statusKey(current?.services.find(item => item.serviceId === service.id)?.status))}`
            ),
          },
          { title: t("quality.method"), note: true, lines: [t("quality.scoreNote")] },
        ],
      });
      if (saved) exportStatus.set("quality.exported");
    } catch {
      exportStatus.set("quality.exportFailed");
    } finally {
      exporting.set(false);
    }
  }

  const metrics = () => [
    [t("speed.ping"), display(stats().latency, " ms")],
    [t("quality.jitter"), display(stats().jitter, " ms")],
    [t("quality.failure"), display(stats().failure, "%")],
    [t("speed.download"), display(quality.current()?.download, " Mbps")],
    [t("speed.upload"), display(quality.current()?.upload, " Mbps")],
  ];

  const facts = () => {
    const exit = ip();
    return [
      [t("check.exitIp"), showIp() ? exit?.ip || "—" : maskIp(exit?.ip || "")],
      [t("exit.provider"), exit?.geo?.isp || "—"],
      ["ASN", exit?.geo?.asn ? `AS${exit.geo.asn}` : "—"],
      [t("quality.location"), [exit?.country, exit?.geo?.region, exit?.geo?.city].filter(Boolean).join(" · ") || "—"],
      [t("quality.ipType"), t("quality.unassessed")],
      [t("quality.blacklist"), t("quality.unassessed")],
    ];
  };

  const history = () => [...(quality.history()[quality.currentId() ?? ""] ?? [])].reverse();

  return (
    <View class="min-w-0 gap-6">
      <View accessibilityLabel={t("quality.tab")}>
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <View class="min-w-0 flex-1">
            <Text class="text-title font-bold text-foreground" role="header">
              {selectedNodeName()}
            </Text>
            <View class="mt-1 flex-row items-center gap-1.5">
              <View class={`size-1.5 rounded-full ${connected() ? "bg-success" : "bg-muted-foreground"}`} />
              <Text class="text-caption text-muted-foreground">
                {t(connected() ? "quality.connected" : "quality.disconnected")}
              </Text>
            </View>
          </View>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              icon="download"
              label={t("quality.export")}
              disabled={!quality.current() || quality.running() || exporting()}
              onPress={() => void exportReport()}
            />
            <If
              when={quality.checkingConnection()}
              else={
                <Button
                  variant="primary"
                  icon="activity"
                  label={t(props.healthBusy || ipLoading() ? "check.running" : "quality.start")}
                  disabled={occupied() || !quality.currentId()}
                  onPress={() => void fullCheck()}
                />
              }
            >
              <Button label={`${t("quality.cancel")} ${quality.progress()}/${quality.total()}`} onPress={cancelAll} />
            </If>
          </View>
        </View>
        <Checkbox
          checked={quality.includeSpeed()}
          disabled={quality.running()}
          accessibilityLabel={t("quality.withSpeed")}
          onChange={event => quality.includeSpeed.set(event.checked)}
          class="mt-3 flex-row items-center gap-1.5 self-start disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring"
          indicatorClass="my-[3px] ml-1 mr-[3px] size-3.5 items-center justify-center rounded-[3px] border border-border bg-background checked:border-primary checked:bg-primary"
          indicator={
            <If when={quality.includeSpeed()}>
              <Icon name="check" class="size-3 tint-primary-foreground" />
            </If>
          }
        >
          <Text class="text-caption text-muted-foreground">{t("quality.withSpeed")}</Text>
        </Checkbox>
        <View class="grid grid-cols-2 gap-4 py-5">
          <View class="gap-1">
            <Text class="text-caption text-muted-foreground">{t("quality.overall")}</Text>
            <View class="flex-row items-baseline">
              <Text class="text-metric-lg font-[650] tabular-nums text-foreground">{display(scores().overall)}</Text>
              <Text class="ml-1 text-caption text-muted-foreground">/100</Text>
            </View>
          </View>
          <View class="gap-1">
            <Text class="text-caption text-muted-foreground">{t("quality.reputation")}</Text>
            <Text class="mt-2 text-body font-[650] text-muted-foreground">{t("quality.unassessed")}</Text>
          </View>
        </View>
        <View class="grid grid-cols-5 gap-3 border-y border-line py-3.5">
          <Each of={metrics()}>
            {metric => (
              <View class="min-w-0 gap-1.5">
                <Text class="text-caption text-muted-foreground">{metric()[0]}</Text>
                <Text class="text-body font-bold tabular-nums text-foreground">{metric()[1]}</Text>
              </View>
            )}
          </Each>
        </View>
        <Press
          accessibilityLabel={t("quality.method")}
          accessibilityState={{ expanded: methodOpen() }}
          onPress={() => methodOpen.set(!methodOpen())}
          class="mt-2 flex-row items-center gap-1 self-start focus-visible:outline-2 focus-visible:outline-accent-text"
        >
          <Icon name="disclosure" class={`size-[8px] tint-accent-text ${methodOpen() ? "rotate-90" : ""}`} />
          <Text class="text-caption leading-[1.65] text-accent-text">{t("quality.method")}</Text>
        </Press>
        <If when={methodOpen()}>
          <Note text={t("quality.scoreNote")} />
        </If>
        <If when={quality.current()}>
          <Note
            text={t("check.checkedAt", {
              time: new Date(quality.current()!.checkedAt).toLocaleString(locale()),
            })}
          />
        </If>
        <If when={quality.error() || quality.current()?.error}>
          <Text role="alert" class="text-body text-danger">
            {tx(quality.error() || quality.current()?.error)}
          </Text>
        </If>
        <If when={exportStatus()}>
          <Note status text={t(exportStatus() as "quality.exported")} />
        </If>
      </View>

      <View class="flex-row gap-6 border-t border-line pt-5">
        <View class="min-w-0 flex-[1.2]">
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <Heading text={t("quality.ipTitle")} />
            <View class="flex-row items-center gap-2">
              <Button
                variant="icon"
                icon={showIp() ? "eyeOff" : "eye"}
                accessibilityLabel={t(showIp() ? "exit.hideIp" : "exit.showIp")}
                onPress={() => showIp.set(!showIp())}
              />
              <If
                when={ipLoading()}
                else={
                  <Button
                    variant="icon"
                    icon="refresh"
                    accessibilityLabel={t("exit.refreshExitIp")}
                    disabled={quality.blocked()}
                    onPress={() => void refreshIp()}
                  />
                }
              >
                <View class="size-9 items-center justify-center rounded-field border border-border opacity-50">
                  <Spinner icon="refresh" class="size-4 tint-strong" />
                </View>
              </If>
            </View>
          </View>
          <View class="my-3 gap-2">
            <Each of={facts()}>
              {fact => (
                <View class="flex-row gap-3">
                  <Text class="w-[90px] text-body text-muted-foreground">{fact()[0]}</Text>
                  <Text class="min-w-0 flex-1 text-body text-foreground">{fact()[1]}</Text>
                </View>
              )}
            </Each>
          </View>
          <If when={ip()}>
            <Note
              text={`${t("quality.source")}: ${ip()!.source} · ${new Date(ip()!.checkedAt).toLocaleString(locale())} · ${t(ip()!.viaProxy && routeMode() !== "direct" ? "exit.proxyExit" : "exit.directExit")}`}
            />
          </If>
          <If when={ipError()}>
            <Text role="alert" class="text-body text-danger">
              {tx(ipError())}
            </Text>
          </If>
        </View>
        <View class="min-w-0 flex-1">
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <Heading text={t("check.privacy")} />
            <Button variant="link" label={t("quality.details")} onPress={props.onSecurity} />
          </View>
          <View class="my-3">
            <Each of={props.privacy} key={(item: PrivacyRow) => item.label}>
              {item => (
                <View class="flex-row items-center gap-2 py-2.5">
                  <Icon
                    name={item().tone === "ok" ? "shieldCheck" : item().tone === "bad" ? "shieldAlert" : "shield"}
                    class="size-4 shrink-0 tint-muted-foreground"
                  />
                  <Text class="text-body text-foreground">{item().label}</Text>
                  <Text
                    class={`ml-auto text-body font-medium ${item().tone === "bad" ? "text-danger" : item().tone === "ok" ? "text-success" : "text-muted-foreground"}`}
                  >
                    {verdict(item().tone)}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </View>

      <UnlockCheck
        disabled={occupied() || !quality.currentId()}
        report={quality.current()?.services}
        checking={quality.checkingServices()}
        error={quality.serviceError()}
        onCancel={quality.cancel}
        onCheck={checkServices}
      />

      <If when={quality.currentId() && history().length}>
        <View class="border-t border-line pt-5">
          <Heading text={t("quality.history")} />
          <Note text={t("quality.historyNote")} />
          <Each of={history()}>
            {item => (
              <View class="flex-row flex-wrap justify-between gap-3 py-2">
                <Text class="text-caption text-muted-foreground">
                  {new Date(item().checkedAt).toLocaleString(locale())}
                </Text>
                <Text class="text-caption text-muted-foreground">
                  {`${display(latencyStats(item().samples).latency, " ms")} · ${t("quality.connection")} ${display(qualityScores(item()).connection)}`}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
