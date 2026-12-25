// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import { useNetworkQuality } from "./useNetworkQuality";

const mocks = vi.hoisted(() => ({
  app: {} as any,
  store: { qualityTesting: false },
  api: { begin: vi.fn(), delay: vi.fn(), unlock: vi.fn(), speed: vi.fn(), speedUp: vi.fn(), end: vi.fn() },
}));
vi.mock("./useApp", () => ({ useApp: () => mocks.app }));
vi.mock("../stores/probe", () => ({ useProbeStore: () => mocks.store }));
let mounted: App, quality: ReturnType<typeof useNetworkQuality>;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.store.qualityTesting = false;
  Object.assign(mocks.app, {
    busy: ref(false),
    testing: ref(false),
    speedTesting: ref(false),
    chainTesting: ref(false),
    selectedNode: ref("a"),
    AUTOMATIC_NODE_ID: "auto",
    automaticSelection: ref(null),
    profileKind: ref("external"),
    rawProfile: ref(
      JSON.stringify({ outbounds: [{ tag: "a", type: "socks", server: "example.test", server_port: 443 }] })
    ),
    nodes: ref([
      { id: "a", name: "A", agentOnline: true },
      { id: "b", name: "B", agentOnline: true },
    ]),
    isNative: true,
    bridge: async () => ({ probe: mocks.api }),
  });
  mocks.api.begin.mockResolvedValue("session");
  mocks.api.delay.mockResolvedValue({ delay: 42 });
  mocks.api.unlock.mockResolvedValue({
    items: [{ serviceId: "chatgpt", status: "available", region: "SG" }],
    cancelled: false,
  });
  mocks.api.speed.mockResolvedValue({ mbps: 100 });
  mocks.api.speedUp.mockResolvedValue({ mbps: 10 });
  mocks.api.end.mockResolvedValue(undefined);
  mounted = createApp({
    setup() {
      quality = useNetworkQuality();
      return () => h("div");
    },
  });
  mounted.mount(document.createElement("div"));
});
afterEach(() => mounted.unmount());
it("isolates both nodes and releases the session without changing selection or running bulk speed", async () => {
  await quality.run(["a", "b"]);
  expect(mocks.api.begin.mock.calls[0][1]).toEqual(["a", "b"]);
  expect(mocks.api.delay).toHaveBeenCalledTimes(6);
  expect(mocks.api.unlock).not.toHaveBeenCalled();
  expect(Object.keys(quality.results.value)).toEqual(["a", "b"]);
  expect(mocks.app.selectedNode.value).toBe("a");
  expect(mocks.api.speed).not.toHaveBeenCalled();
  expect(mocks.api.end).toHaveBeenCalledWith("session");
  expect(mocks.store.qualityTesting).toBe(false);
});
it("publishes failure observations and clears stale successes before a retest", async () => {
  await quality.run(["a"]);
  mocks.api.delay.mockRejectedValue(new Error("timeout"));
  mocks.api.speed.mockRejectedValue(new Error("unavailable"));
  await quality.run(["a"], true);
  expect(quality.current.value?.samples).toEqual([null, null, null]);
  expect(quality.current.value?.services).toEqual([]);
  expect(quality.current.value?.error).toContain("unavailable");
});
it("cancellation drops late responses and still releases the session", async () => {
  let resolve!: (v: { delay: number }) => void;
  mocks.api.delay.mockImplementation(
    () =>
      new Promise(r => {
        resolve = r;
      })
  );
  const task = quality.run(["a"]);
  for (let i = 0; i < 8; i++) await nextTick();
  quality.cancel();
  resolve({ delay: 1 });
  await task;
  expect(quality.results.value).toEqual({});
  expect(mocks.api.unlock).not.toHaveBeenCalled();
  expect(mocks.api.end).toHaveBeenCalledWith("session");
  expect(quality.running.value).toBe(false);
});
it("profile replacement drops old measurements, while node selection selects matching evidence", async () => {
  await quality.run(["a", "b"]);
  mocks.app.selectedNode.value = "b";
  expect(quality.current.value?.name).toBe("B");
  mocks.app.rawProfile.value = "{}";
  await nextTick();
  expect(quality.results.value).toEqual({});
  expect(quality.history.value).toEqual({});
});
it("bandwidth is opt-in and mutually exclusive with existing probes", async () => {
  mocks.app.speedTesting.value = true;
  await quality.run(["a"], true);
  expect(mocks.api.begin).not.toHaveBeenCalled();
  mocks.app.speedTesting.value = false;
  await quality.run(["a"], true);
  expect(quality.current.value?.download).toBe(100);
  expect(quality.current.value?.upload).toBe(10);
});
it("a failed session setup unlocks the UI and reports the error", async () => {
  mocks.api.begin.mockRejectedValueOnce(new Error("core failed"));
  await quality.run(["a"]);
  expect(quality.error.value).toContain("core failed");
  expect(quality.running.value).toBe(false);
  expect(mocks.store.qualityTesting).toBe(false);
});

it("shows latency before bandwidth finishes and never starts unlock checks", async () => {
  let finish!: (value: { mbps: number }) => void;
  mocks.api.speed.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const task = quality.run(["a"], true);
  await vi.waitFor(() => expect(mocks.api.speed).toHaveBeenCalled());
  expect(quality.current.value?.samples).toEqual([42, 42, 42]);
  expect(quality.current.value?.download).toBeNull();
  expect(quality.running.value).toBe(true);
  expect(mocks.api.unlock).not.toHaveBeenCalled();
  finish({ mbps: 123 });
  await task;
  expect(quality.current.value?.download).toBe(123);
});
it("runs service checks independently and publishes each completed group", async () => {
  await quality.run(["a"]);
  const connection = quality.results.value.a;
  mocks.api.delay.mockClear();
  let finish!: (value: any) => void;
  mocks.api.unlock
    .mockResolvedValueOnce({
      items: [{ serviceId: "chatgpt", status: "available", region: "SG" }],
      cancelled: false,
    })
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
  const task = quality.runServices("a", ["chatgpt", "claude", "gemini", "copilot", "netflix"]);
  await vi.waitFor(() => expect(mocks.api.unlock).toHaveBeenCalledTimes(2));
  expect(quality.current.value?.services[0].serviceId).toBe("chatgpt");
  expect(quality.checkingServices.value).toBe(true);
  expect(quality.checkingConnection.value).toBe(false);
  expect(quality.results.value.a).toBe(connection);
  expect(mocks.api.delay).not.toHaveBeenCalled();
  expect(mocks.api.speed).not.toHaveBeenCalled();
  finish({ items: [{ serviceId: "netflix", status: "partial", region: "SG" }], cancelled: false });
  await task;
  expect(quality.current.value?.services.map(s => s.serviceId)).toEqual(["chatgpt", "netflix"]);
  expect(quality.history.value.a).toHaveLength(1);
  // A failed retest of one service clears that service alone: the connection result and the other
  // services stay.
  mocks.api.unlock.mockRejectedValueOnce(new Error("service timeout"));
  await quality.runServices("a", ["netflix"]);
  expect(quality.current.value?.services.map(s => s.serviceId)).toEqual(["chatgpt"]);
  expect(quality.serviceError.value).toContain("service timeout");
  expect(quality.current.value?.error).toBeUndefined();
  expect(quality.results.value.a).toBe(connection);
  expect(quality.running.value).toBe(false);
});
it("can check services before connection quality without manufacturing latency evidence", async () => {
  await quality.runServices("a", ["chatgpt"]);
  expect(quality.current.value?.services).toHaveLength(1);
  expect(quality.current.value?.samples).toEqual([]);
  expect(mocks.api.delay).not.toHaveBeenCalled();
  expect(quality.history.value).toEqual({});
  await quality.run(["a"]);
  expect(quality.current.value?.samples).toEqual([42, 42, 42]);
  expect(quality.current.value?.services).toHaveLength(1);
});
it("cancelling services ignores late results and releases the probe lock", async () => {
  let finish!: (value: any) => void;
  mocks.api.unlock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const task = quality.runServices("a", ["chatgpt"]);
  await vi.waitFor(() => expect(mocks.api.unlock).toHaveBeenCalled());
  quality.cancel();
  finish({ items: [{ serviceId: "chatgpt", status: "available", region: "SG" }], cancelled: false });
  await task;
  expect(quality.current.value).toBeUndefined();
  expect(quality.running.value).toBe(false);
  expect(mocks.store.qualityTesting).toBe(false);
});

it("preserves the reason for failed latency samples and clears it on a successful retest", async () => {
  mocks.api.delay.mockRejectedValue(new Error("native.probeTimedOut"));
  await quality.run(["a"]);
  expect(quality.current.value?.samples).toEqual([null, null, null]);
  expect(quality.current.value?.error).toBe("native.probeTimedOut");
  mocks.api.delay.mockResolvedValue({ delay: 42 });
  await quality.run(["a"]);
  expect(quality.current.value?.error).toBeUndefined();
  expect(quality.current.value?.samples).toEqual([42, 42, 42]);
});
