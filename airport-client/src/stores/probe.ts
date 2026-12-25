import { defineStore, storeToRefs } from "pinia";
import { ref, watch, computed } from "vue";
import { msg, type Text } from "../i18n";
import { isNative } from "../lib/platform";
import { parseProfileConfig, parseSingBoxProfile } from "../lib/profiles";
import { sortByLatency } from "../lib/node-order";
import { AUTOMATIC_NODE_ID, automaticLatencies, outboundTag } from "../lib/automatic-selection";
import { useCoreStore } from "./core";
import { useNodesStore } from "./nodes";
import { useSubscriptionsStore } from "./subscriptions";
import { useChainStore } from "./chain";
import { useLogsStore } from "./logs";
import { useConnectionStore } from "./connection";
import { type Bridge, type Tone, type SpeedSample, type AutomaticSelection, type ProbeState } from "../types";

// probe: latency probing, speed testing, chain testing, and automatic selection, all run through the isolated test core (mutually exclusive with batch testing).
export const useProbeStore = defineStore(
  "probe",
  () => {
    const core = useCoreStore();
    const { phase, connected, message } = storeToRefs(core);
    const nodesStore = useNodesStore();
    const { nodes, latencies, coldLatencies, warmedLatencies, selectedNode, nodeSort } = storeToRefs(nodesStore);
    const subs = useSubscriptionsStore();
    const { rawProfile, profileKind } = storeToRefs(subs);
    const chainStore = useChainStore();
    const { chainTesting, chainDelay, chainError } = storeToRefs(chainStore);
    const { addActivity } = useLogsStore();

    const testing = ref(false);
    const qualityTesting = ref(false);
    const probeSummary = ref<Text>("");
    const speedTesting = ref(false);
    const speedProgressMbps = ref(0);
    const speedPing = ref<number | null>(null);
    const speedResult = ref<SpeedSample | null>(null);
    const speedUpProgressMbps = ref(0);
    const speedUpResult = ref<SpeedSample | null>(null);
    const speedError = ref<Text>("");
    const probeStates = ref<Record<string, ProbeState>>({});
    const probeErrors = ref<Record<string, Text>>({});
    const probeProgress = ref(0);
    const probeTotal = ref(0);
    const probeConcurrency = ref(16);
    const probeCancelling = ref(false);

    let activeProbeSession: string | null = null;
    let speedRun = 0;
    let chainRun = 0;
    let probeRun = 0;
    let automaticTimer: ReturnType<typeof setTimeout> | undefined;
    let automaticGeneration = 0;

    const automaticSelection = ref<AutomaticSelection | null>(null);

    // Keep rows in place while testing: the order uses the pre-run latencies and is re-sorted once when the run finishes, rather than jumping as each result arrives.
    const orderDelays = ref<Record<string, number>>({});
    watch(
      [latencies, testing],
      () => {
        if (!testing.value) orderDelays.value = { ...latencies.value };
      },
      { deep: true, immediate: true }
    );
    const sortedNodes = computed(() =>
      nodeSort.value === "latency" ? sortByLatency(nodes.value, orderDelays.value) : nodes.value
    );

    async function refreshAutomaticSelection() {
      const run = automaticGeneration;
      if (!isNative || phase.value !== "CONNECTED" || selectedNode.value !== AUTOMATIC_NODE_ID) return;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const result = await invoke<AutomaticSelection | null>("get_auto_selection");
        if (run === automaticGeneration) {
          automaticSelection.value = result;
          if (!testing.value && result?.delays) {
            const delays = automaticLatencies(result.delays, nodes.value, profileKind.value === "external");
            for (const [id, delay] of Object.entries(delays)) {
              // Explicit batch results retain their matching cold/warm measurements.
              if (!probeStates.value[id]) latencies.value[id] = delay;
            }
          }
        }
      } catch {
        if (run === automaticGeneration) automaticSelection.value = null;
      } finally {
        if (run === automaticGeneration) automaticTimer = setTimeout(refreshAutomaticSelection, 5000);
      }
    }
    watch([phase, selectedNode, rawProfile], () => {
      automaticGeneration++;
      clearTimeout(automaticTimer);
      automaticSelection.value = null;
      void refreshAutomaticSelection();
    });

    function delayTone(delay: number): Tone {
      return delay <= 100 ? "good" : delay <= 300 ? "fair" : "bad";
    }
    function latencyTone(id: string): Tone {
      if (id === AUTOMATIC_NODE_ID)
        return connected.value && automaticSelection.value?.delay ? delayTone(automaticSelection.value.delay) : "idle";
      // An offline node's old measurement means nothing: the label says "offline", so a
      // green/amber pill next to it would contradict it.
      if (!nodes.value.find(node => node.id === id)?.agentOnline) return "idle";
      const state = probeStates.value[id];
      if (state === "failed") return "bad";
      const value = latencies.value[id];
      return value === undefined || state === "queued" || state === "testing" ? "idle" : delayTone(value);
    }
    function latencyLabel(id: string) {
      if (id === AUTOMATIC_NODE_ID)
        return !connected.value
          ? "nodes.testedAfterConnect"
          : automaticSelection.value?.delay
            ? `${automaticSelection.value.delay} ms`
            : "nodes.testing";
      if (!nodes.value.find(node => node.id === id)?.agentOnline) return "nodes.offline";
      const state = probeStates.value[id];
      if (state === "queued") return "nodes.queued";
      if (state === "testing") return "nodes.testing";
      if (state === "failed")
        return probeErrors.value[id] === "native.probeTimedOut" ? "nodes.timedOut" : "status.failed";
      const value = latencies.value[id];
      return value === undefined ? "nodes.notTested" : `${value} ms`;
    }

    function cancelProbes() {
      const { bridge } = useConnectionStore();
      probeRun++;
      if (testing.value) probeCancelling.value = true;
      const session = activeProbeSession;
      if (session)
        void bridge()
          .then(client => client.probe.end(session))
          .catch(() => {});
    }

    async function testLatencies(only?: string[]) {
      if (qualityTesting.value || speedTesting.value || chainTesting.value) {
        message.value = "nodes.testBusy";
        return;
      }
      const { bridge } = useConnectionStore();
      if (testing.value) {
        cancelProbes();
        probeSummary.value = "nodes.stoppingTest";
        return;
      }
      if (!isNative || !rawProfile.value) {
        message.value = "nodes.testNeedsDesktop";
        return;
      }
      const run = ++probeRun;
      const candidates = nodes.value.filter(node => node.agentOnline && (!only || only.includes(node.id)));
      if (!candidates.length) {
        probeSummary.value = "nodes.nothingToTest";
        return;
      }
      const external = profileKind.value === "external";
      const tagFor = (id: string) => (external ? id : `node-${id.replaceAll("-", "").slice(0, 8)}`);
      testing.value = true;
      probeCancelling.value = false;
      probeProgress.value = 0;
      probeTotal.value = candidates.length;
      // A subset run (single-node retest, filtered test) must not wipe the other nodes'
      // settled states; a full run replaces the whole map so stale entries cannot linger.
      const queued = Object.fromEntries(candidates.map(node => [node.id, "queued" as ProbeState]));
      probeStates.value = only ? { ...probeStates.value, ...queued } : queued;
      // Old measurements stay on screen until a fresh result replaces them (mainstream-client
      // behavior); only the candidates' previous errors are cleared, each node's values are
      // overwritten or dropped as its own result arrives.
      for (const node of candidates) delete probeErrors.value[node.id];
      probeSummary.value = "nodes.preparingTest";
      let succeeded = 0;
      const started = performance.now();
      try {
        const config = external ? JSON.stringify(parseSingBoxProfile(rawProfile.value).config) : rawProfile.value;
        const client = await bridge();
        // 每个节点独占一个本地监听端口，分批释放，避免大订阅耗尽文件描述符。
        const batchSize = 96;
        for (let offset = 0; offset < candidates.length && run === probeRun; offset += batchSize) {
          const batch = candidates.slice(offset, offset + batchSize);
          const session = await client.probe.begin(
            config,
            batch.map(node => tagFor(node.id))
          );
          activeProbeSession = session;
          try {
            let cursor = 0;
            // probeConcurrency workers. A freed slot immediately picks the next queued node, so one slow node doesn't hold up the whole batch or block interaction.
            const worker = async () => {
              while (run === probeRun && cursor < batch.length) {
                const node = batch[cursor++];
                probeStates.value[node.id] = "testing";
                try {
                  const result = await client.probe.delay(session, tagFor(node.id));
                  if (run !== probeRun) return;
                  latencies.value[node.id] = result.delay;
                  coldLatencies.value[node.id] = result.coldDelay;
                  warmedLatencies.value[node.id] = result.warmed;
                  probeStates.value[node.id] = "success";
                  succeeded++;
                } catch (error) {
                  if (run !== probeRun) return;
                  probeStates.value[node.id] = "failed";
                  probeErrors.value[node.id] = String(error);
                  // A node that just failed must not keep showing its old measurement.
                  delete latencies.value[node.id];
                  delete coldLatencies.value[node.id];
                  delete warmedLatencies.value[node.id];
                }
                probeProgress.value++;
                probeSummary.value = msg("nodes.testProgress", {
                  done: probeProgress.value,
                  total: candidates.length,
                  count: succeeded,
                });
              }
            };
            await Promise.all(
              Array.from(
                {
                  length: Math.min(Math.max(1, Math.min(64, probeConcurrency.value)), batch.length),
                },
                worker
              )
            );
          } finally {
            activeProbeSession = null;
            await client.probe.end(session).catch(() => {});
          }
        }
        if (run === probeRun) {
          const seconds = ((performance.now() - started) / 1000).toFixed(1);
          // 单节点复测和筛选结果不能代表整份订阅。
          const allFailed = external && !only && candidates.length > 1 && succeeded === 0;
          const summary = allFailed
            ? msg("nodes.allFailed", { total: candidates.length })
            : msg("nodes.testSummary", { count: succeeded, total: candidates.length, seconds });
          probeSummary.value = summary;
          addActivity(msg("log.nodeTest", { summary }));
        }
      } catch (error) {
        if (run === probeRun) probeSummary.value = msg("nodes.testFailed", { error: String(error) });
      } finally {
        testing.value = false;
        probeCancelling.value = false;
        for (const [id, status] of Object.entries(probeStates.value)) {
          if (status === "queued" || status === "testing") delete probeStates.value[id];
        }
        // A cancelled run ends here with the "stopping test" notice still up; clear it,
        // or the nodes page claims to be stopping forever.
        if (probeSummary.value === "nodes.stoppingTest") probeSummary.value = "";
      }
    }

    // One-node retest from the latency pill. A no-op while a batch runs: calling
    // testLatencies then would toggle-cancel the whole run instead of retesting.
    async function retestNode(id: string) {
      if (testing.value || id === AUTOMATIC_NODE_ID) return;
      await testLatencies([id]);
    }

    // End-to-end chain measurement: after applying the chain to the probe config, time one request through the exit outbound — the core routes it as entry → … → exit → target.
    async function testChain(ids: string[]) {
      const { bridge } = useConnectionStore();
      if (chainTesting.value) {
        chainRun++;
        const session = activeProbeSession;
        if (session)
          void bridge()
            .then(client => client.probe.end(session))
            .catch(() => {});
        chainTesting.value = false;
        return;
      }
      if (ids.length < 2) return;
      if (testing.value || qualityTesting.value || speedTesting.value) {
        message.value = "nodes.testBusy";
        return;
      }
      if (!isNative || !rawProfile.value) {
        message.value = "nodes.testNeedsDesktop";
        return;
      }
      const external = profileKind.value === "external";
      const tagFor = (id: string) => (external ? id : `node-${id.replaceAll("-", "").slice(0, 8)}`);
      const run = ++chainRun;
      chainTesting.value = true;
      chainDelay.value = null;
      chainError.value = "";
      let session: string | null = null;
      let client: Bridge | null = null;
      try {
        const cfg: any = parseProfileConfig(rawProfile.value, external);
        const tags = ids.map(tagFor);
        const byTag = new Map<string, any>((cfg.outbounds ?? []).map((o: any) => [o.tag, o]));
        if (!tags.every(tag => byTag.has(tag))) throw new Error("native.probeNodeNotFound");
        for (let i = 1; i < tags.length; i++) byTag.get(tags[i]).detour = tags[i - 1];
        const exitTag = tags[tags.length - 1];
        client = await bridge();
        session = await client.probe.begin(JSON.stringify(cfg), [exitTag]);
        activeProbeSession = session;
        if (run !== chainRun) return;
        const result = await client.probe.delay(session, exitTag);
        if (run !== chainRun) return;
        chainDelay.value = result.delay;
      } catch (error) {
        if (run === chainRun) chainError.value = String(error);
      } finally {
        if (session && client) await client.probe.end(session).catch(() => {});
        if (activeProbeSession === session) activeProbeSession = null;
        if (run === chainRun) chainTesting.value = false;
      }
    }
    // Past end-to-end results no longer describe the edited chain; clear them when the draft changes.
    function clearChainTest() {
      chainDelay.value = null;
      chainError.value = "";
    }

    // Speed test: for the given (default: currently selected) node, first measure latency once as the ping, then measure the actual download rate through the isolated test core.
    async function testSpeed(nodeId?: string) {
      const { bridge } = useConnectionStore();
      if (speedTesting.value) return;
      const external = profileKind.value === "external";
      const id =
        nodeId ||
        (selectedNode.value === AUTOMATIC_NODE_ID
          ? nodes.value.find(node => outboundTag(node.id, external) === automaticSelection.value?.tag)?.id
          : selectedNode.value);
      if (testing.value || qualityTesting.value || chainTesting.value) {
        speedError.value = "nodes.testBusy";
        return;
      }
      if (!isNative || !rawProfile.value || !id) {
        speedError.value = "nodes.testNeedsDesktop";
        return;
      }
      const tag = outboundTag(id, external);
      const run = ++speedRun;
      speedTesting.value = true;
      speedResult.value = null;
      speedError.value = "";
      speedProgressMbps.value = 0;
      speedPing.value = null;
      speedUpResult.value = null;
      speedUpProgressMbps.value = 0;
      let session: string | null = null;
      let client: Bridge | null = null;
      let stop: (() => void) | undefined;
      let stopUp: (() => void) | undefined;
      try {
        const config = external ? JSON.stringify(parseSingBoxProfile(rawProfile.value).config) : rawProfile.value;
        client = await bridge();
        stop = await client.probe.onSpeedProgress(p => {
          if (run === speedRun && speedTesting.value) speedProgressMbps.value = p.mbps;
        });
        stopUp = await client.probe.onSpeedUpProgress(p => {
          if (run === speedRun && speedTesting.value) speedUpProgressMbps.value = p.mbps;
        });
        session = await client.probe.begin(config, [tag]);
        activeProbeSession = session;
        if (run !== speedRun) return;
        // Measure latency first as the ping; failure is not fatal (the download result is authoritative), and the download will surface the real error.
        try {
          speedPing.value = (await client.probe.delay(session, tag)).delay;
        } catch {
          speedPing.value = null;
        }
        if (run !== speedRun) return;
        const result = await client.probe.speed(session, tag);
        if (run !== speedRun) return;
        speedResult.value = result;
        speedProgressMbps.value = result.mbps;
        // After the download, measure upload next; an upload failure doesn't clear the download result already obtained, it just marks upload as unavailable.
        try {
          const up = await client.probe.speedUp(session, tag);
          if (run !== speedRun) return;
          speedUpResult.value = up;
          speedUpProgressMbps.value = up.mbps;
        } catch {
          if (run === speedRun) speedUpResult.value = null;
        }
      } catch (error) {
        if (run === speedRun) speedError.value = String(error);
      } finally {
        stop?.();
        stopUp?.();
        if (session && client) await client.probe.end(session).catch(() => {});
        if (activeProbeSession === session) activeProbeSession = null;
        if (run === speedRun) speedTesting.value = false;
      }
    }
    // Close dialog / cancel: invalidate the current round and end the test core; the backend download loop exits as soon as it detects cancelled.
    function cancelSpeedTest() {
      const { bridge } = useConnectionStore();
      speedRun++;
      const session = activeProbeSession;
      if (session)
        void bridge()
          .then(client => client.probe.end(session))
          .catch(() => {});
      speedTesting.value = false;
      speedProgressMbps.value = 0;
      speedUpProgressMbps.value = 0;
    }

    function teardown() {
      automaticGeneration++;
      clearTimeout(automaticTimer);
      cancelProbes();
    }

    return {
      qualityTesting,
      testing,
      probeSummary,
      speedTesting,
      speedProgressMbps,
      speedPing,
      speedResult,
      speedUpProgressMbps,
      speedUpResult,
      speedError,
      probeStates,
      probeErrors,
      probeProgress,
      probeTotal,
      probeConcurrency,
      probeCancelling,
      automaticSelection,
      sortedNodes,
      delayTone,
      latencyTone,
      latencyLabel,
      cancelProbes,
      testLatencies,
      retestNode,
      testChain,
      clearChainTest,
      testSpeed,
      cancelSpeedTest,
      teardown,
    };
  },
  { persist: { key: "airport.probe", pick: ["probeConcurrency"] } }
);
