// src/composables/useNetworkQuality.ts of the Tauri shell: latency samples, bandwidth and service
// checks of a node through the isolated test core. It lives and ends with the page that asks for it.
import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import type { QualityResult } from "../../../src/lib/network-quality.ts";
import { AUTOMATIC_NODE_ID } from "../../../src/lib/automatic-selection.ts";
import { parseSingBoxProfile } from "../../../src/lib/profiles.ts";
import type { Text } from "../../../src/i18n/index.ts";
import { core } from "../native.ts";
import { busy } from "../stores/core.ts";
import { automaticSelection, nodes, rawProfile, selectedNode } from "../stores/nodes.ts";
import { chainTesting, put, qualityTesting, speedTesting, testing } from "../stores/probe.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useNetworkQuality() {
  const results = signal<Record<string, QualityResult>>({});
  const history = signal<Record<string, QualityResult[]>>({});
  const serviceResults = signal<Record<string, QualityResult>>({});
  const error = signal<Text>("");
  const serviceError = signal<Text>("");
  const operation = signal<"connection" | "services">("connection");
  const running = signal(false);
  const progress = signal(0);
  const total = signal(0);
  const includeSpeed = signal(false);
  let generation = 0;
  let activeSession: string | null = null;

  const currentId = computed(() =>
    selectedNode() === AUTOMATIC_NODE_ID
      ? nodes().find(node => node.id === automaticSelection()?.tag)?.id
      : selectedNode() || undefined
  );
  const current = computed((): QualityResult | undefined => {
    const id = currentId();
    if (!id) return undefined;
    const connection = results()[id];
    const service = serviceResults()[id];
    return connection || service ? { ...(connection || service), services: service?.services || [] } : undefined;
  });
  const blocked = () => busy() || testing() || speedTesting() || chainTesting() || qualityTesting();

  function cancel() {
    generation++;
    // Stays busy until the run has released the isolated core, or the next check would take a
    // session that is still being cleaned up.
    if (activeSession) void core.probe.end(activeSession).catch(() => {});
  }

  async function execute(ids: string[], bandwidth: boolean, serviceIds?: string[]) {
    if (untracked(running) || untracked(blocked)) return;
    const target = serviceIds ? serviceError : error;
    const candidates = untracked(nodes).filter(node => node.agentOnline && ids.includes(node.id));
    const raw = untracked(rawProfile);
    if (!candidates.length || !raw) return target.set("nodes.nothingToTest");
    const ticket = ++generation;
    batch(() => {
      operation.set(serviceIds ? "services" : "connection");
      running.set(true);
      qualityTesting.set(true);
      progress.set(0);
      total.set(candidates.length);
      target.set("");
      // The two kinds of check update independently, so retesting one service keeps the others'
      // results.
      for (const node of candidates) {
        if (!serviceIds) put(results, node.id, undefined);
        else {
          const known = untracked(serviceResults)[node.id];
          if (known)
            put(serviceResults, node.id, {
              ...known,
              services: known.services.filter(item => !serviceIds.includes(item.serviceId)),
            });
        }
      }
    });
    try {
      const config = JSON.stringify(parseSingBoxProfile(raw).config);
      // The isolated core takes at most 512 inbounds.
      for (let offset = 0; offset < candidates.length && ticket === generation; offset += 512) {
        const chunk = candidates.slice(offset, offset + 512);
        const session = await core.probe.begin(
          config,
          chunk.map(node => node.id)
        );
        activeSession = session;
        try {
          let cursor = 0;
          const worker = async () => {
            while (ticket === generation && cursor < chunk.length) {
              const node = chunk[cursor++];
              const result: QualityResult = {
                nodeId: node.id,
                name: node.name,
                checkedAt: "",
                samples: [],
                services: [],
                download: null,
                upload: null,
              };
              const publish = () => {
                if (ticket !== generation) return;
                result.checkedAt = new Date().toISOString();
                const snapshot = { ...result, samples: [...result.samples], services: [...result.services] };
                put(serviceIds ? serviceResults : results, node.id, snapshot);
              };
              try {
                if (serviceIds) {
                  result.services = [...(untracked(serviceResults)[node.id]?.services || [])];
                  // In groups, so the page does not wait for every service to show the first ones.
                  for (let next = 0; next < serviceIds.length && ticket === generation; next += 4) {
                    const report = await core.probe.unlock(session, node.id, serviceIds.slice(next, next + 4));
                    if (report.cancelled || ticket !== generation) return;
                    result.services.push(...report.items);
                    publish();
                  }
                } else {
                  for (let sample = 0; sample < 3 && ticket === generation; sample++) {
                    try {
                      result.samples.push((await core.probe.delay(session, node.id)).delay);
                    } catch (failure) {
                      result.samples.push(null);
                      // A failed sample counts towards the score and keeps its reason.
                      result.error ??= message(failure);
                    }
                    publish();
                  }
                  if (ticket !== generation) return;
                  if (bandwidth) {
                    try {
                      result.download = (await core.probe.speed(session, node.id)).mbps;
                    } catch (failure) {
                      result.error = message(failure);
                    }
                    publish();
                    if (ticket !== generation) return;
                    try {
                      result.upload = (await core.probe.speedUp(session, node.id)).mbps;
                    } catch (failure) {
                      result.error = message(failure);
                    }
                  }
                }
              } catch (failure) {
                if (serviceIds) {
                  if (ticket === generation) serviceError.set(message(failure));
                } else result.error = message(failure);
              }
              if (ticket !== generation) return;
              publish();
              if (!serviceIds) put(history, node.id, [...(untracked(history)[node.id] || []), result].slice(-10));
              progress.set(untracked(progress) + 1);
            }
          };
          await Promise.all(Array.from({ length: Math.min(bandwidth ? 1 : 2, chunk.length) }, worker));
        } finally {
          await core.probe.end(session).catch(() => {});
          if (activeSession === session) activeSession = null;
        }
      }
    } catch (failure) {
      if (ticket === generation) target.set(message(failure));
    } finally {
      batch(() => {
        running.set(false);
        qualityTesting.set(false);
      });
    }
  }

  // A new config can change what a node of the same name means, so every assessment goes.
  effect(() => {
    rawProfile();
    untracked(() => {
      cancel();
      batch(() => {
        results.set({});
        history.set({});
        serviceResults.set({});
        serviceError.set("");
      });
    });
  });
  cleanup(cancel);

  return {
    history,
    currentId,
    current,
    running,
    progress,
    total,
    error,
    serviceError,
    includeSpeed,
    blocked,
    checkingConnection: () => running() && operation() === "connection",
    checkingServices: () => running() && operation() === "services",
    run: (ids: string[], bandwidth = false) => execute(ids, bandwidth),
    runServices: (id: string, serviceIds: string[]) => execute([id], false, serviceIds),
    cancel,
  };
}

export type NetworkQualityState = ReturnType<typeof useNetworkQuality>;
