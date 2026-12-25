// pages/network-check: the quality of the node in use, and the security of how traffic leaves. Both
// sections stay mounted, so switching between them loses neither.
import { cleanup, signal, untracked, View } from "nsh";
import { HealthCard } from "../components/network/HealthCard.tsx";
import { NetworkQuality, type PrivacyRow } from "../components/network/NetworkQuality.tsx";
import { changeConnectionMode, RepairDialog, SecurityCard } from "../components/network/SecurityCard.tsx";
import { SpeedTestDialog } from "../components/network/SpeedTestDialog.tsx";
import { useHealthCheck } from "../hooks/useHealthCheck.ts";
import { useNetworkQuality } from "../hooks/useNetworkQuality.ts";
import { useNetworkRepair } from "../hooks/useNetworkRepair.ts";
import { t } from "../i18n.ts";
import { system } from "../native.ts";
import { busy, connected, connectionMode } from "../stores/core.ts";
import { scrollPageToTop } from "../stores/navigation.ts";
import { cancelSpeedTest } from "../stores/probe.ts";
import { repairNetwork } from "../stores/settings.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

export function NetworkCheck() {
  const section = signal<"quality" | "security">("quality");
  const speedOpen = signal(false);
  const repairOpen = signal(false);
  const protecting = signal(false);
  let alive = true;

  const quality = useNetworkQuality();
  const repair = useNetworkRepair({
    inspect: () => system.networkCheck(),
    blocked: busy,
    repair: async (keys, onProgress) => {
      // The dialog steps aside for the confirmation, and comes back with the progress.
      repairOpen.set(false);
      try {
        return await repairNetwork(keys, key => {
          if (alive) repairOpen.set(true);
          onProgress(key);
        });
      } finally {
        if (alive) repairOpen.set(true);
      }
    },
  });
  const check = useHealthCheck(() => {
    if (!untracked(repair.busy)) repair.invalidate();
  });
  cleanup(() => {
    alive = false;
    cancelSpeedTest();
  });

  const privacy = (): PrivacyRow[] => {
    const readings = check.readings();
    return [
      { label: t("check.dnsLeak"), ...readings.dnsLeak },
      { label: t("check.ipv6Leak"), ...readings.ipv6Leak },
      { label: t("check.webrtcLeak"), ...readings.webrtcLeak },
    ];
  };

  function show(value: "quality" | "security") {
    section.set(value);
    scrollPageToTop();
  }

  async function protect() {
    if (busy() || protecting()) return;
    protecting.set(true);
    try {
      await changeConnectionMode("tun");
      if (connectionMode() === "tun" && connected()) await check.run();
    } finally {
      protecting.set(false);
    }
  }

  return (
    <View class="min-w-0 gap-3">
      <View class="mb-2 self-start">
        <SegmentedControl
          value={section()}
          label={t("nav.networkCheck")}
          options={[
            { value: "quality", label: t("quality.tab"), icon: "gauge" },
            { value: "security", label: t("quality.security"), icon: "shieldCheck" },
          ]}
          onChange={value => show(value as "quality" | "security")}
        />
      </View>
      <View class={section() === "quality" ? "" : "hidden"}>
        <NetworkQuality
          quality={quality}
          checkHealth={check.run}
          cancelHealth={check.cancel}
          healthBusy={check.status() === "running"}
          privacy={privacy()}
          onSecurity={() => show("security")}
        />
      </View>
      <View class={section() === "security" ? "gap-3" : "hidden"}>
        <View class="gap-3">
          <SecurityCard
            repair={repair}
            modeBusy={protecting()}
            onRepair={() => {
              repairOpen.set(true);
              void repair.detect();
            }}
          />
          <HealthCard
            check={check}
            testing={quality.running()}
            protecting={protecting()}
            onSpeedTest={() => speedOpen.set(true)}
            onProtect={() => void protect()}
          />
        </View>
      </View>
      <RepairDialog open={repairOpen()} repair={repair} onClose={() => repairOpen.set(false)} />
      <SpeedTestDialog open={speedOpen()} nodeId={quality.currentId()} onClose={() => speedOpen.set(false)} />
    </View>
  );
}
