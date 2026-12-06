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
    // 保持 busy 到 finally 释放隔离内核，防止下一次检测抢占清理中的会话。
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
    // 两类检测独立更新；重测单项服务时保留其他服务的结果。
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
      // 分块遵循隔离内核的 512 个入站上限；前端仅保留两个检测 worker。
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
                  // 分组回传已完成的服务，不再等全部服务结束才更新页面。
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
                      // 失败样本参与评分，同时保留原因，避免只有低分却无法判断问题。
                      result.error ??= reason instanceof Error ? reason.message : String(reason);
                    }
                    // 延迟和速率逐步展示，不让后续慢请求挡住已完成的结果。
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
  // 配置变化会改变同名节点含义；清除所有评估。节点切换只改变展示，不中断独立批量检测。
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
