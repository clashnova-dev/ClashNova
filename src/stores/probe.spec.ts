// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useNodesStore } from "./nodes";
import { useProbeStore } from "./probe";
import { parseSingBoxProfile } from "../lib/profiles";

const api = vi.hoisted(() => ({
  begin: vi.fn(),
  delay: vi.fn(),
  end: vi.fn(),
}));
const raw = JSON.stringify({
  outbounds: Array.from({ length: 513 }, (_, i) => ({
    tag: "n" + i,
    type: "socks",
    server: "127.0.0.1",
    server_port: 10000 + i,
  })),
});
vi.mock("../lib/platform", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/platform")>()),
  isNative: true,
}));
vi.mock("./connection", () => ({ useConnectionStore: () => ({ bridge: async () => ({ probe: api }) }) }));
vi.mock("./logs", () => ({ useLogsStore: () => ({ addActivity() {} }) }));
vi.mock("./subscriptions", async () => {
  const { defineStore } = await import("pinia");
  return {
    useSubscriptionsStore: defineStore("subscriptions", {
      state: () => ({ profileKind: "external", rawProfile: raw }),
    }),
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  setActivePinia(createPinia());
  useNodesStore().nodes = parseSingBoxProfile(raw).nodes;
  api.begin.mockResolvedValue("session");
  api.end.mockResolvedValue(undefined);
  api.delay.mockResolvedValue({ delay: 30, coldDelay: 60, warmed: true });
});

it("releases each session before the next and tests more than 512 nodes exactly once", async () => {
  const store = useProbeStore();
  const pending = new Set<string>();
  let overlap = false;
  api.begin.mockImplementation(async (_raw: string, tags: string[]) => {
    if (pending.size) overlap = true;
    pending.add(tags[0]);
    return tags[0];
  });
  api.end.mockImplementation(async (session: string) => pending.delete(session));
  await store.testLatencies();
  expect(overlap).toBe(false);
  expect(pending.size).toBe(0);
  expect(api.begin.mock.calls.map(([, tags]) => tags.length)).toEqual([96, 96, 96, 96, 96, 33]);
  expect(new Set(api.delay.mock.calls.map(([, tag]) => tag)).size).toBe(513);
  expect(store.probeProgress).toBe(513);
  expect(store.latencyLabel("n512")).toBe("30 ms");
});

it("keeps successful results and separates timeouts from rejection", async () => {
  const store = useProbeStore();
  api.delay.mockRejectedValueOnce("native.probeTimedOut").mockRejectedValueOnce("native.probeFailed");
  await store.testLatencies(["n0", "n1", "n2"]);
  expect(store.latencyLabel("n0")).toBe("nodes.timedOut");
  expect(store.latencyLabel("n1")).toBe("status.failed");
  expect(store.latencyLabel("n2")).toBe("30 ms");
});

it("cancellation during setup releases the new session without dispatching more work", async () => {
  const store = useProbeStore();
  api.begin.mockImplementation(async () => {
    store.cancelProbes();
    return "pending";
  });
  await store.testLatencies();
  expect(api.end).toHaveBeenCalledWith("pending");
  expect(api.begin).toHaveBeenCalledTimes(1);
  expect(api.delay).not.toHaveBeenCalled();
  expect(store.testing).toBe(false);
  expect(store.probeStates).toEqual({});
});

it("reports total subscription failure only for a complete run", async () => {
  const store = useProbeStore();
  useNodesStore().nodes = useNodesStore().nodes.slice(0, 56);
  api.delay.mockRejectedValue("native.probeFailed");
  await store.testLatencies();
  expect(store.probeSummary).toEqual({ key: "nodes.allFailed", values: { total: 56 } });
  await store.testLatencies(["n0", "n1"]);
  expect(store.probeSummary).toMatchObject({ key: "nodes.testSummary", values: { count: 0, total: 2 } });
  api.delay.mockResolvedValueOnce({ delay: 16, coldDelay: 16, warmed: false });
  await store.testLatencies();
  expect(store.probeSummary).toMatchObject({ key: "nodes.testSummary", values: { count: 1, total: 56 } });
});
