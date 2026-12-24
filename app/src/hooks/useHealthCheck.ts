// The connectivity and privacy check of pages/network-check: four figures and three leak rows, reset
// whenever the way traffic leaves changes.
import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import {
  ipv6Assessment,
  isPublicIp,
  webrtcAssessment,
  type PrivacyTone,
  type RtcObservation,
} from "../../../src/lib/privacy-check.ts";
import type { Text } from "../../../src/i18n/index.ts";
import { locale } from "../i18n.ts";
import { system, type NetworkObservations } from "../native.ts";
import { busy, connectionMode, networkSettings, phase } from "../stores/core.ts";
import { automaticSelection, chain, selectedNode } from "../stores/nodes.ts";
import { routeMode } from "../stores/preferences.ts";

export type Reading = { text: Text; tone: PrivacyTone };

const pending: Reading = { text: "check.pending", tone: "idle" };
const notRun: Reading = { text: "check.notRun", tone: "idle" };

const initial = () => ({
  local: pending,
  proxy: pending,
  dns: pending,
  exit: pending,
  dnsLeak: notRun,
  ipv6Leak: notRun,
  webrtcLeak: notRun,
});

/** The original asks the WebView's WebRTC for its public candidates; here the native side asks the
 * STUN server itself, and the answer is read the same way (lib/webrtc-check.ts). */
async function webrtc(): Promise<RtcObservation> {
  const { kind, ips } = await system.stun();
  if (kind !== "addresses") return { kind };
  const open = ips.filter(isPublicIp);
  return open.length ? { kind: "public", ips: open } : { kind: "lan" };
}

export function useHealthCheck(onReset: () => void) {
  const status = signal<"idle" | "running" | "done">("idle");
  const readings = signal(initial());
  const ran = signal(false);
  const checkedAt = signal("");
  const error = signal("");
  let generation = 0;

  const reset = () =>
    batch(() => {
      readings.set(initial());
      ran.set(false);
      checkedAt.set("");
      error.set("");
    });

  function observed(native: NetworkObservations, rtc: RtcObservation) {
    readings.set({
      local: { text: native.localOk ? "check.localOk" : "check.localFail", tone: native.localOk ? "ok" : "bad" },
      proxy: {
        text: native.proxy === "ok" ? "check.proxyOk" : native.proxy === "fail" ? "check.proxyFail" : "check.proxyOff",
        tone: native.proxy === "ok" ? "ok" : native.proxy === "fail" ? "bad" : "idle",
      },
      dns: { text: native.dnsOk ? "check.dnsOk" : "check.dnsFail", tone: native.dnsOk ? "ok" : "bad" },
      exit: { text: native.exitIp || "check.exitFail", tone: native.exitIp ? "ok" : "bad" },
      dnsLeak: !native.connected
        ? { text: "check.dnsLeakNeedConnection", tone: "idle" }
        : { text: native.mode === "tun" ? "check.dnsLeakTun" : "check.dnsLeakSystem", tone: "warn" },
      ipv6Leak: ipv6Assessment(native),
      webrtcLeak: webrtcAssessment(rtc, native),
    });
  }

  async function run() {
    if (untracked(status) === "running" || untracked(busy)) return;
    const ticket = ++generation;
    batch(() => {
      reset();
      status.set("running");
    });
    const [result, rtcResult] = await Promise.allSettled([system.networkCheck(), webrtc()]);
    if (ticket !== generation) return;
    batch(() => {
      ran.set(true);
      status.set("done");
      checkedAt.set(new Date().toLocaleString(untracked(locale)));
      const rtc: RtcObservation = rtcResult.status === "fulfilled" ? rtcResult.value : { kind: "off" };
      if (result.status === "fulfilled") observed(result.value, rtc);
      else {
        const reason = result.reason;
        error.set(reason instanceof Error ? reason.message : String(reason));
        readings.set({ ...untracked(readings), webrtcLeak: webrtcAssessment(rtc) });
      }
    });
  }

  function cancel() {
    generation++;
    status.set("idle");
  }

  // The automatic group is polled every few seconds; only a change of exit counts.
  const automaticTag = computed(() => automaticSelection()?.tag);
  let first = true;
  effect(() => {
    phase();
    connectionMode();
    selectedNode();
    routeMode();
    networkSettings();
    automaticTag();
    chain().join("|");
    // Nothing to reset when the page has just appeared.
    if (first) {
      first = false;
      return;
    }
    untracked(() => {
      generation++;
      batch(() => {
        reset();
        status.set("idle");
      });
      onReset();
    });
  });
  cleanup(() => generation++);

  return { status, readings, ran, checkedAt, error, run, cancel };
}

export type HealthCheckState = ReturnType<typeof useHealthCheck>;
