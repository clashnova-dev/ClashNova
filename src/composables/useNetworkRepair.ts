import { computed, onUnmounted, ref } from "vue";

import {
  REPAIR_KEYS,
  type RepairKey,
  type RepairStatus,
  type RepairObservation,
  type RepairReport,
  type RepairProgress,
} from "../lib/network-repair";
export { REPAIR_KEYS } from "../lib/network-repair";
export type { RepairKey, RepairStatus, RepairObservation } from "../lib/network-repair";

export function useNetworkRepair(options: {
  inspect: () => Promise<RepairObservation>;
  repair: (keys: RepairKey[], onProgress: RepairProgress) => Promise<RepairReport | null>;
  blocked: () => boolean;
}) {
  const checks = ref<Record<RepairKey, RepairStatus>>({
    connection: "unknown",
    systemProxy: "unknown",
    dns: "unknown",
  });
  const busy = ref(false),
    error = ref("");
  const details = ref<Partial<Record<RepairKey, string>>>({});
  let generation = 0;
  const detecting = computed(() => REPAIR_KEYS.some(key => checks.value[key] === "checking"));
  // Both a failed operation and a re-check that is still wrong leave the retry available.
  const problemKeys = computed(() =>
    REPAIR_KEYS.filter(key => ["problem", "failed", "unresolved"].includes(checks.value[key]))
  );
  function apply(result: RepairObservation) {
    checks.value = {
      connection: result.repair?.connection ?? (result.connected ? "unknown" : "off"),
      systemProxy: result.repair?.systemProxy ?? (result.connected && result.mode === "system" ? "unknown" : "off"),
      dns: result.dnsOk ? "ok" : "problem",
    };
    error.value = result.repair?.systemProxyError || "";
  }
  async function detect() {
    if (busy.value || detecting.value || options.blocked()) return;
    const ticket = ++generation;
    error.value = "";
    details.value = {};
    for (const key of REPAIR_KEYS) checks.value[key] = "checking";
    try {
      const result = await options.inspect();
      if (ticket === generation) apply(result);
    } catch (reason) {
      if (ticket !== generation) return;
      for (const key of REPAIR_KEYS) checks.value[key] = "unknown";
      error.value = reason instanceof Error ? reason.message : String(reason);
    }
  }
  async function run(keys: RepairKey[]) {
    const targets = REPAIR_KEYS.filter(key => keys.includes(key));
    if (!targets.length || busy.value || detecting.value || options.blocked()) return;
    const ticket = ++generation;
    const previous = { ...checks.value };
    const previousDetails = { ...details.value };
    busy.value = true;
    error.value = "";
    for (const key of targets) {
      checks.value[key] = "pending";
      delete details.value[key];
    }
    let report: RepairReport | null = null;
    try {
      report = await options.repair(targets, key => {
        if (ticket === generation && targets.includes(key)) checks.value[key] = "fixing";
      });
      if (ticket !== generation) return;
      if (report === null) {
        checks.value = previous;
        details.value = previousDetails;
        return;
      }
      const result = await options.inspect();
      if (ticket !== generation) return;
      apply(result);
      for (const key of targets) {
        const item = report.find(item => item.key === key);
        if (!item) checks.value[key] = "unknown";
        else if (item.error) {
          checks.value[key] = "failed";
          details.value[key] = item.error;
        } else if (checks.value[key] === "ok") checks.value[key] = "fixed";
        else if (checks.value[key] === "problem") {
          checks.value[key] = "unresolved";
          details.value[key] = "secnet.repairStillProblem";
        }
      }
    } catch (reason) {
      if (ticket !== generation) return;
      for (const key of targets) {
        const item = report?.find(item => item.key === key);
        checks.value[key] = report && !item?.error ? "unknown" : "failed";
        if (item?.error) details.value[key] = item.error;
      }
      error.value = reason instanceof Error ? reason.message : String(reason);
    } finally {
      busy.value = false;
    }
  }
  function invalidate() {
    generation++;
    details.value = {};
    error.value = "";
    checks.value = { connection: "unknown", systemProxy: "unknown", dns: "unknown" };
  }
  onUnmounted(invalidate);
  return { checks, busy, error, details, detecting, problemKeys, detect, run, invalidate };
}
