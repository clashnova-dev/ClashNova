// src/composables/useNetworkRepair.ts of the Tauri shell: what each part of the network looks like,
// before and after a repair. It ends with the page that asks for it.
import { batch, cleanup, computed, signal, untracked } from "nsh";
import {
  REPAIR_KEYS,
  type RepairKey,
  type RepairObservation,
  type RepairProgress,
  type RepairReport,
  type RepairStatus,
} from "../../../src/lib/network-repair.ts";

type Checks = Record<RepairKey, RepairStatus>;
type Details = Partial<Record<RepairKey, string>>;

const unknown = (): Checks => ({ connection: "unknown", systemProxy: "unknown", dns: "unknown" });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useNetworkRepair(options: {
  inspect: () => Promise<RepairObservation>;
  repair: (keys: RepairKey[], onProgress: RepairProgress) => Promise<RepairReport | null>;
  blocked: () => boolean;
}) {
  const checks = signal<Checks>(unknown());
  const busy = signal(false);
  const error = signal("");
  const details = signal<Details>({});
  let generation = 0;
  const detecting = computed(() => REPAIR_KEYS.some(key => checks()[key] === "checking"));
  const mark = (key: RepairKey, status: RepairStatus) => checks.set({ ...untracked(checks), [key]: status });
  const explain = (key: RepairKey, detail: string) => details.set({ ...untracked(details), [key]: detail });

  function apply(result: RepairObservation) {
    checks.set({
      connection: result.repair?.connection ?? (result.connected ? "unknown" : "off"),
      systemProxy: result.repair?.systemProxy ?? (result.connected && result.mode === "system" ? "unknown" : "off"),
      dns: result.dnsOk ? "ok" : "problem",
    });
    error.set(result.repair?.systemProxyError || "");
  }

  async function detect() {
    if (untracked(busy) || untracked(detecting) || untracked(options.blocked)) return;
    const ticket = ++generation;
    batch(() => {
      error.set("");
      details.set({});
      checks.set({ connection: "checking", systemProxy: "checking", dns: "checking" });
    });
    try {
      const result = await options.inspect();
      if (ticket === generation) apply(result);
    } catch (failure) {
      if (ticket !== generation) return;
      batch(() => {
        checks.set(unknown());
        error.set(message(failure));
      });
    }
  }

  async function run(keys: RepairKey[]) {
    const targets = REPAIR_KEYS.filter(key => keys.includes(key));
    if (!targets.length || untracked(busy) || untracked(detecting) || untracked(options.blocked)) return;
    const ticket = ++generation;
    const previous = untracked(checks);
    const previousDetails = untracked(details);
    batch(() => {
      busy.set(true);
      error.set("");
      for (const key of targets) {
        mark(key, "pending");
        explain(key, "");
      }
    });
    let report: RepairReport | null = null;
    try {
      report = await options.repair(targets, key => {
        if (ticket === generation && targets.includes(key)) mark(key, "fixing");
      });
      if (ticket !== generation) return;
      if (report === null) {
        batch(() => {
          checks.set(previous);
          details.set(previousDetails);
        });
        return;
      }
      const result = await options.inspect();
      if (ticket !== generation) return;
      const done = report;
      batch(() => {
        apply(result);
        for (const key of targets) {
          const item = done.find(entry => entry.key === key);
          if (!item) mark(key, "unknown");
          else if (item.error) {
            mark(key, "failed");
            explain(key, item.error);
          } else if (untracked(checks)[key] === "ok") mark(key, "fixed");
          else if (untracked(checks)[key] === "problem") {
            mark(key, "unresolved");
            explain(key, "secnet.repairStillProblem");
          }
        }
      });
    } catch (failure) {
      if (ticket !== generation) return;
      batch(() => {
        for (const key of targets) {
          const item = report?.find(entry => entry.key === key);
          mark(key, report && !item?.error ? "unknown" : "failed");
          if (item?.error) explain(key, item.error);
        }
        error.set(message(failure));
      });
    } finally {
      busy.set(false);
    }
  }

  function invalidate() {
    generation++;
    batch(() => {
      details.set({});
      error.set("");
      checks.set(unknown());
    });
  }
  cleanup(invalidate);
  return { checks, busy, error, details, detecting, detect, run, invalidate };
}

export type NetworkRepairState = ReturnType<typeof useNetworkRepair>;
