import { computed, onUnmounted, ref, watch } from "vue";
import { useApp } from "./useApp";
import { useProbeStore } from "../stores/probe";
import { outboundTag } from "../lib/automatic-selection";
import { parseSingBoxProfile } from "../lib/profiles";
import type { QualityResult } from "../lib/network-quality";
import type { ProbeApi } from "../bridge/api/probe.api";

export function useNetworkQuality() {
  const app = useApp();
  const probeStore = useProbeStore();
  const results = ref<Record<string, QualityResult>>({});
  const history = ref<Record<string, QualityResult[]>>({});
  const serviceResults = ref<Record<string, QualityResult>>({});
  const serviceError = ref("");
  const operation = ref<"connection" | "services">("connection");
  const running = ref(false),
    progress = ref(0),
    total = ref(0),
    error = ref("");
  const includeSpeed = ref(false);
  let generation = 0;
  let active: { api: ProbeApi; session: string } | undefined;
  const currentId = computed(() =>
    app.selectedNode.value === app.AUTOMATIC_NODE_ID
      ? app.nodes.value.find(
          n => outboundTag(n.id, app.profileKind.value === "external") === app.automaticSelection.value?.tag
        )?.id
      : app.selectedNode.value
  );
  const checkingServices = computed(() => running.value && operation.value === "services");
  const checkingConnection = computed(() => running.value && operation.value === "connection");
  const current = computed(() => {
    const id = currentId.value;
    if (!id) return undefined;
    const connection = results.value[id];
    const service = serviceResults.value[id];
    return connection || service ? { ...(connection || service), services: service?.services || [] } : undefined;
  });
  const blocked = computed(
    () =>
      app.busy.value ||
      app.testing.value ||
      app.speedTesting.value ||
      app.chainTesting.value ||
      probeStore.qualityTesting
  );

  function cancel() {
    generation++;
    const target = active;
    // Stay busy until finally releases the isolated core, or the next check would grab a session
    // that is still being cleaned up.
    if (target) void target.api.end(target.session).catch(() => undefined);
  }
  function run(ids: string[], bandwidth = false) {
    return execute(ids, bandwidth);
  }
  function runServices(id: string, serviceIds: string[]) {
    return execute([id], false, serviceIds);
  }
  async function execute(ids: string[], bandwidth: boolean, serviceIds?: string[]) {
    if (running.value || blocked.value || !app.isNative) return;
    const targetError = serviceIds ? serviceError : error;
    const candidates = app.nodes.value.filter(node => node.agentOnline && ids.includes(node.id));
    if (!candidates.length || !app.rawProfile.value) {
      targetError.value = "nodes.nothingToTest";
      return;
    }
    const ticket = ++generation;
    operation.value = serviceIds ? "services" : "connection";
    running.value = true;
    probeStore.qualityTesting = true;
    progress.value = 0;
    total.value = candidates.length;
    targetError.value = "";
    // The two kinds of check update independently, so retesting one service keeps the others'
    // results.
    for (const node of candidates) {
      if (!serviceIds) delete results.value[node.id];
      else if (serviceResults.value[node.id]) {
        serviceResults.value[node.id].services = serviceResults.value[node.id].services.filter(
          item => !serviceIds.includes(item.serviceId)
        );
      }
    }
    try {
      const external = app.profileKind.value === "external";
      const raw = app.rawProfile.value;
      const config = external ? JSON.stringify(parseSingBoxProfile(raw).config) : raw;
      const api = (await app.bridge()).probe;
      // The chunking respects the isolated core's limit of 512 inbounds, and the frontend keeps
      // only two workers.
      for (let offset = 0; offset < candidates.length && ticket === generation; offset += 512) {
        const chunk = candidates.slice(offset, offset + 512);
        const session = await api.begin(
          config,
          chunk.map(node => outboundTag(node.id, external))
        );
        active = { api, session };
        try {
          let cursor = 0;
          const worker = async () => {
            while (ticket === generation && cursor < chunk.length) {
              const node = chunk[cursor++],
                tag = outboundTag(node.id, external);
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
                if (serviceIds) serviceResults.value[node.id] = snapshot;
                else results.value[node.id] = snapshot;
              };
              try {
                if (serviceIds) {
                  result.services = [...(serviceResults.value[node.id]?.services || [])];
                  // Finished services come back in groups, so the page no longer waits for every
                  // one of them.
                  for (let offset = 0; offset < serviceIds.length && ticket === generation; offset += 4) {
                    const report = await api.unlock(session, tag, serviceIds.slice(offset, offset + 4));
                    if (report.cancelled || ticket !== generation) return;
                    result.services.push(...report.items);
                    publish();
                  }
                } else {
                  for (let sample = 0; sample < 3 && ticket === generation; sample++) {
                    try {
                      result.samples.push((await api.delay(session, tag)).delay);
                    } catch (reason) {
                      result.samples.push(null);
                      // A failed sample counts towards the score and keeps its reason, or there
                      // would be a low score with no way to tell what went wrong.
                      result.error ??= reason instanceof Error ? reason.message : String(reason);
                    }
                    // Latency and rate appear as they arrive, so a later slow request does not
                    // hold back the results already in.
                    publish();
                  }
                  if (ticket !== generation) return;
                  if (bandwidth) {
                    try {
                      result.download = (await api.speed(session, tag)).mbps;
                    } catch (reason) {
                      result.error = String(reason);
                    }
                    publish();
                    if (ticket !== generation) return;
                    try {
                      result.upload = (await api.speedUp(session, tag)).mbps;
                    } catch (reason) {
                      result.error = String(reason);
                    }
                  }
                }
              } catch (reason) {
                if (serviceIds) {
                  if (ticket === generation) serviceError.value = String(reason);
                } else result.error = String(reason);
              }
              if (ticket !== generation) return;
              publish();
              if (!serviceIds) history.value[node.id] = [...(history.value[node.id] || []), result].slice(-10);
              progress.value++;
            }
          };
          await Promise.all(Array.from({ length: Math.min(bandwidth ? 1 : 2, chunk.length) }, worker));
        } finally {
          await api.end(session).catch(() => undefined);
          if (active?.session === session) active = undefined;
        }
      }
    } catch (reason) {
      if (ticket === generation) targetError.value = String(reason);
    } finally {
      running.value = false;
      probeStore.qualityTesting = false;
    }
  }
  // A config change can change what a node of the same name means, so every assessment is
  // cleared. Switching node only changes what is shown and does not interrupt a batch check
  // running on its own.
  watch(app.rawProfile, () => {
    cancel();
    results.value = {};
    history.value = {};
    serviceResults.value = {};
    serviceError.value = "";
  });
  onUnmounted(cancel);
  return {
    results,
    history,
    currentId,
    current,
    running,
    progress,
    total,
    error,
    serviceError,
    checkingConnection,
    checkingServices,
    includeSpeed,
    blocked,
    run,
    runServices,
    cancel,
  };
}
