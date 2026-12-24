// src/stores/probe.ts of the Tauri shell: latency tests of the nodes and the end-to-end test of a
// chain, both through the isolated test core so the connection in use is left alone.
import { batch, signal, untracked, type Signal } from "nsh";
import { msg, type Text } from "../../../src/i18n/index.ts";
import { AUTOMATIC_NODE_ID } from "../../../src/lib/automatic-selection.ts";
import { sortByLatency } from "../../../src/lib/node-order.ts";
import { parseProfileConfig, parseSingBoxProfile } from "../../../src/lib/profiles.ts";
import type { SpeedSample } from "../../../src/types/probe.ts";
import type { Tone } from "../../../src/types/ui.ts";
import { core } from "../native.ts";
import { addActivity } from "./activity.ts";
import { setMessage } from "./connection.ts";
import { connected } from "./core.ts";
import {
  automaticSelection,
  coldLatencies,
  delayTone,
  latencies,
  nodes,
  probeErrors,
  profileKind,
  probeStates,
  rawProfile,
  warmedLatencies,
} from "./nodes.ts";
import { nodeSort, probeConcurrency } from "./preferences.ts";

export const testing = signal(false);
export const probeSummary = signal<Text>("");
export const probeProgress = signal(0);
export const probeTotal = signal(0);
export const probeCancelling = signal(false);
export const chainTesting = signal(false);
export const chainDelay = signal<number | null>(null);
export const chainError = signal<Text>("");
/** Set by the network quality runs, which use the same test core. */
export const qualityTesting = signal(false);
export const speedTesting = signal(false);
export const speedResult = signal<SpeedSample | null>(null);
export const speedUpResult = signal<SpeedSample | null>(null);
export const speedProgressMbps = signal(0);
export const speedUpProgressMbps = signal(0);
export const speedPing = signal<number | null>(null);
export const speedError = signal<Text>("");

let activeSession: string | null = null;
let probeRun = 0;
let chainRun = 0;
let speedRun = 0;

// Rows stay put while a test runs: the order uses the figures from before it, and is sorted once
// more when it ends.
const heldDelays = signal<Record<string, number>>({});
export const sortedNodes = () =>
  nodeSort() === "latency" ? sortByLatency(nodes(), testing() ? heldDelays() : latencies()) : nodes();

export function latencyTone(id: string): Tone {
  if (id === AUTOMATIC_NODE_ID) {
    const delay = automaticSelection()?.delay;
    return connected() && delay ? delayTone(delay) : "idle";
  }
  // An offline node's old figure means nothing; its label says "offline".
  if (!nodes().find(node => node.id === id)?.agentOnline) return "idle";
  const state = probeStates()[id];
  if (state === "failed") return "bad";
  const value = latencies()[id];
  return value === undefined || state === "queued" || state === "testing" ? "idle" : delayTone(value);
}

export function latencyLabel(id: string): Text {
  if (id === AUTOMATIC_NODE_ID) {
    if (!connected()) return "nodes.testedAfterConnect";
    const delay = automaticSelection()?.delay;
    return delay ? `${delay} ms` : "nodes.testing";
  }
  if (!nodes().find(node => node.id === id)?.agentOnline) return "nodes.offline";
  const state = probeStates()[id];
  if (state === "queued") return "nodes.queued";
  if (state === "testing") return "nodes.testing";
  if (state === "failed") return probeErrors()[id] === "native.probeTimedOut" ? "nodes.timedOut" : "status.failed";
  const value = latencies()[id];
  return value === undefined ? "nodes.notTested" : `${value} ms`;
}

/** Writes one entry of a by-node record; `undefined` removes it. */
export function put<T>(target: Signal<Record<string, T>>, id: string, value: T | undefined) {
  const next = { ...untracked(target) };
  if (value === undefined) delete next[id];
  else next[id] = value;
  target.set(next);
}

const endSession = (session: string) => core.probe.end(session).catch(() => {});

export function cancelProbes() {
  probeRun++;
  if (testing()) probeCancelling.set(true);
  if (activeSession) void endSession(activeSession);
}

/** Tests `only`, or every node; a second call while one runs stops it. */
export async function testLatencies(only?: string[]) {
  if (qualityTesting() || speedTesting() || chainTesting()) return setMessage("nodes.testBusy");
  if (testing()) {
    cancelProbes();
    probeSummary.set("nodes.stoppingTest");
    return;
  }
  if (!rawProfile()) return setMessage("nodes.testNeedsDesktop");
  const run = ++probeRun;
  const candidates = nodes().filter(node => node.agentOnline && (!only || only.includes(node.id)));
  if (!candidates.length) {
    probeSummary.set("nodes.nothingToTest");
    return;
  }
  // A test of a few nodes keeps what is known of the others; a full one starts over. Old figures
  // stay on screen until a fresh one replaces them.
  const queued = Object.fromEntries(candidates.map(node => [node.id, "queued" as const]));
  batch(() => {
    heldDelays.set(latencies());
    testing.set(true);
    probeCancelling.set(false);
    probeProgress.set(0);
    probeTotal.set(candidates.length);
    probeStates.set(only ? { ...probeStates(), ...queued } : queued);
    for (const node of candidates) put(probeErrors, node.id, undefined);
    probeSummary.set("nodes.preparingTest");
  });
  let succeeded = 0;
  const started = Date.now();
  try {
    const config = JSON.stringify(parseSingBoxProfile(rawProfile()).config);
    // Each node takes a local port of its own, so a large subscription goes through in batches
    // rather than running the process out of file descriptors.
    const batchSize = 96;
    for (let offset = 0; offset < candidates.length && run === probeRun; offset += batchSize) {
      const group = candidates.slice(offset, offset + batchSize);
      const session = await core.probe.begin(
        config,
        group.map(node => node.id)
      );
      activeSession = session;
      try {
        // A free worker takes the next node at once, so one slow node holds nothing up.
        let cursor = 0;
        const worker = async () => {
          while (run === probeRun && cursor < group.length) {
            const { id } = group[cursor++];
            put(probeStates, id, "testing");
            try {
              const result = await core.probe.delay(session, id);
              if (run !== probeRun) return;
              batch(() => {
                put(latencies, id, result.delay);
                put(coldLatencies, id, result.coldDelay);
                put(warmedLatencies, id, result.warmed);
                put(probeStates, id, "success");
              });
              succeeded++;
            } catch (error) {
              if (run !== probeRun) return;
              // A node that just failed must not keep showing its old figure.
              batch(() => {
                put(probeStates, id, "failed");
                put(probeErrors, id, String(error));
                put(latencies, id, undefined);
                put(coldLatencies, id, undefined);
                put(warmedLatencies, id, undefined);
              });
            }
            probeProgress.set(untracked(probeProgress) + 1);
            probeSummary.set(
              msg("nodes.testProgress", {
                done: untracked(probeProgress),
                total: candidates.length,
                count: succeeded,
              })
            );
          }
        };
        const workers = Math.min(Math.max(1, Math.min(64, probeConcurrency())), group.length);
        await Promise.all(Array.from({ length: workers }, worker));
      } finally {
        await endSession(session);
        if (activeSession === session) activeSession = null;
      }
    }
    if (run !== probeRun) return;
    // One node tried again, or what a filter leaves, says nothing of the whole subscription.
    const allFailed = profileKind() === "external" && !only && candidates.length > 1 && succeeded === 0;
    const summary = allFailed
      ? msg("nodes.allFailed", { total: candidates.length })
      : msg("nodes.testSummary", {
          count: succeeded,
          total: candidates.length,
          seconds: ((Date.now() - started) / 1000).toFixed(1),
        });
    probeSummary.set(summary);
    addActivity(msg("log.nodeTest", { summary }));
  } catch (error) {
    if (run === probeRun) probeSummary.set(msg("nodes.testFailed", { error: String(error) }));
  } finally {
    batch(() => {
      testing.set(false);
      probeCancelling.set(false);
      // What never finished goes back to untested.
      probeStates.set(
        Object.fromEntries(
          Object.entries(untracked(probeStates)).filter(([, state]) => state !== "queued" && state !== "testing")
        )
      );
      // A stopped run ends here with "stopping" still up.
      if (untracked(probeSummary) === "nodes.stoppingTest") probeSummary.set("");
    });
  }
}

/** One node again, from its latency pill. Nothing while a test runs: that would stop it. */
export async function retestNode(id: string) {
  if (testing() || id === AUTOMATIC_NODE_ID) return;
  await testLatencies([id]);
}

/** One request through the exit of the chain, which the core routes entry → … → exit. A second
 * call while one runs stops it. */
export async function testChain(ids: string[]) {
  if (chainTesting()) {
    chainRun++;
    if (activeSession) void endSession(activeSession);
    chainTesting.set(false);
    return;
  }
  if (ids.length < 2) return;
  if (testing() || qualityTesting() || speedTesting()) return setMessage("nodes.testBusy");
  if (!rawProfile()) return setMessage("nodes.testNeedsDesktop");
  const run = ++chainRun;
  batch(() => {
    chainTesting.set(true);
    chainDelay.set(null);
    chainError.set("");
  });
  let session: string | null = null;
  try {
    const config: any = parseProfileConfig(rawProfile(), true);
    const byTag = new Map<string, any>((config.outbounds ?? []).map((item: any) => [item.tag, item]));
    if (!ids.every(tag => byTag.has(tag))) throw new Error("native.probeNodeNotFound");
    for (let i = 1; i < ids.length; i++) byTag.get(ids[i]).detour = ids[i - 1];
    const exit = ids[ids.length - 1];
    session = await core.probe.begin(JSON.stringify(config), [exit]);
    activeSession = session;
    if (run !== chainRun) return;
    const result = await core.probe.delay(session, exit);
    if (run === chainRun) chainDelay.set(result.delay);
  } catch (error) {
    if (run === chainRun) chainError.set(error instanceof Error ? error.message : String(error));
  } finally {
    if (session) await endSession(session);
    if (activeSession === session) activeSession = null;
    if (run === chainRun) chainTesting.set(false);
  }
}

/** A result no longer describes a chain that was edited. */
export function clearChainTest() {
  chainDelay.set(null);
  chainError.set("");
}

/** Times a download and then an upload through one node, after its latency as the ping. */
export async function testSpeed(id: string) {
  if (speedTesting()) return;
  if (testing() || qualityTesting() || chainTesting()) return speedError.set("nodes.testBusy");
  if (!rawProfile() || !id) return speedError.set("nodes.testNeedsDesktop");
  const run = ++speedRun;
  batch(() => {
    speedTesting.set(true);
    speedError.set("");
    speedResult.set(null);
    speedUpResult.set(null);
    speedProgressMbps.set(0);
    speedUpProgressMbps.set(0);
    speedPing.set(null);
  });
  let session: string | null = null;
  const stops: (() => void)[] = [];
  try {
    const config = JSON.stringify(parseSingBoxProfile(rawProfile()).config);
    stops.push(
      await core.probe.onSpeedProgress(progress => {
        if (run === speedRun && speedTesting()) speedProgressMbps.set(progress.mbps);
      }),
      await core.probe.onSpeedUpProgress(progress => {
        if (run === speedRun && speedTesting()) speedUpProgressMbps.set(progress.mbps);
      })
    );
    session = await core.probe.begin(config, [id]);
    activeSession = session;
    if (run !== speedRun) return;
    // A missing ping is no failure: the download says what is really wrong.
    const ping = await core.probe.delay(session, id).then(
      result => result.delay,
      () => null
    );
    if (run !== speedRun) return;
    speedPing.set(ping);
    const result = await core.probe.speed(session, id);
    if (run !== speedRun) return;
    batch(() => {
      speedResult.set(result);
      speedProgressMbps.set(result.mbps);
    });
    // A failed upload leaves the download's figure standing.
    const up = await core.probe.speedUp(session, id).catch(() => null);
    if (run !== speedRun) return;
    batch(() => {
      speedUpResult.set(up);
      if (up) speedUpProgressMbps.set(up.mbps);
    });
  } catch (error) {
    if (run === speedRun) speedError.set(error instanceof Error ? error.message : String(error));
  } finally {
    stops.forEach(stop => stop());
    if (session) await endSession(session);
    if (activeSession === session) activeSession = null;
    if (run === speedRun) speedTesting.set(false);
  }
}

export function cancelSpeedTest() {
  speedRun++;
  if (speedTesting() && activeSession) void endSession(activeSession);
  speedTesting.set(false);
}
