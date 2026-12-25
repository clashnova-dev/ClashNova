// @vitest-environment jsdom
import { createApp, h, type App } from "vue";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { useNetworkRepair, type RepairObservation } from "./useNetworkRepair";
let app: App, repair: ReturnType<typeof useNetworkRepair>;
const inspect = vi.fn(),
  fix = vi.fn();
let blocked = false;
const observation = (patch: Partial<RepairObservation> = {}): RepairObservation => ({
  connected: true,
  mode: "system",
  dnsOk: true,
  repair: { connection: "ok", systemProxy: "ok" },
  ...patch,
});
beforeEach(() => {
  vi.resetAllMocks();
  blocked = false;
  inspect.mockResolvedValue(observation());
  fix.mockImplementation(async (keys: string[], progress: (key: string) => void) =>
    keys.map(key => {
      progress(key);
      return { key };
    })
  );
  app = createApp({
    setup() {
      repair = useNetworkRepair({ inspect, repair: fix, blocked: () => blocked });
      return () => h("div");
    },
  });
  app.mount(document.createElement("div"));
});
afterEach(() => app.unmount());
it("does not flag disconnected or TUN-only system proxy as broken", async () => {
  inspect.mockResolvedValue(observation({ connected: false, repair: { connection: "off", systemProxy: "off" } }));
  await repair.detect();
  expect(repair.checks.value).toEqual({ connection: "off", systemProxy: "off", dns: "ok" });
  expect(repair.problemKeys.value).toEqual([]);
  inspect.mockResolvedValue(observation({ mode: "tun", repair: { connection: "ok", systemProxy: "off" } }));
  await repair.detect();
  expect(repair.problemKeys.value).toEqual([]);
});
it("does not claim unknown system configuration is healthy on older backends", async () => {
  inspect.mockResolvedValue(observation({ repair: undefined }));
  await repair.detect();
  expect(repair.checks.value.systemProxy).toBe("unknown");
});
it("executes DNS repair and distinguishes a still broken resolver", async () => {
  inspect.mockResolvedValue(observation({ dnsOk: false }));
  await repair.detect();
  expect(repair.problemKeys.value).toEqual(["dns"]);
  await repair.run(["dns"]);
  expect(fix).toHaveBeenCalledWith(["dns"], expect.any(Function));
  expect(repair.checks.value.dns).toBe("unresolved");
  expect(repair.details.value.dns).toBe("secnet.repairStillProblem");
});
it("keeps failed repairs retryable and exposes the real error", async () => {
  inspect.mockResolvedValue(observation({ repair: { connection: "ok", systemProxy: "problem" } }));
  await repair.detect();
  fix.mockRejectedValueOnce(new Error("proxy permission denied"));
  await repair.run(["systemProxy"]);
  expect(repair.checks.value.systemProxy).toBe("failed");
  expect(repair.problemKeys.value).toEqual(["systemProxy"]);
  expect(repair.error.value).toContain("proxy permission denied");
  inspect.mockResolvedValue(observation());
  await repair.run(repair.problemKeys.value);
  expect(repair.checks.value.systemProxy).toBe("fixed");
  expect(fix).toHaveBeenLastCalledWith(["systemProxy"], expect.any(Function));
});
it("explicitly reconnects a failed connection but does not repair DNS incidentally", async () => {
  inspect.mockResolvedValue(
    observation({ connected: false, dnsOk: false, repair: { connection: "problem", systemProxy: "off" } })
  );
  await repair.detect();
  inspect.mockResolvedValue(observation({ dnsOk: false }));
  await repair.run(["connection"]);
  expect(fix).toHaveBeenCalledWith(["connection"], expect.any(Function));
  expect(repair.checks.value.connection).toBe("fixed");
  expect(repair.checks.value.dns).toBe("problem");
});
it("does not report a cancelled confirmation as repair failure", async () => {
  await repair.detect();
  const previous = { ...repair.checks.value };
  fix.mockResolvedValue(null);
  await repair.run(["connection"]);
  expect(repair.checks.value).toEqual(previous);
  expect(inspect).toHaveBeenCalledTimes(1);
});
it("diagnostic errors remain unconfirmed instead of turning into repair failures", async () => {
  inspect.mockRejectedValueOnce(new Error("native.connectionStateBusy"));
  await repair.detect();
  expect(Object.values(repair.checks.value)).toEqual(["unknown", "unknown", "unknown"]);
  expect(repair.error.value).toContain("native.connectionStateBusy");
});
it("ignores stale diagnostics and prevents overlapping repair actions", async () => {
  let finish!: (v: RepairObservation) => void;
  inspect.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const task = repair.detect();
  await repair.run(["connection"]);
  expect(fix).not.toHaveBeenCalled();
  repair.invalidate();
  finish(observation());
  await task;
  expect(repair.checks.value.connection).toBe("unknown");
});

it("does not label a completed repair as failed when verification times out", async () => {
  await repair.detect();
  inspect.mockRejectedValueOnce(new Error("diagnostics timeout"));
  await repair.run(["systemProxy"]);
  expect(fix).toHaveBeenCalled();
  expect(repair.checks.value.systemProxy).toBe("unknown");
  expect(repair.error.value).toBe("diagnostics timeout");
});

it("reports per-item failures without hiding successful repairs", async () => {
  fix.mockResolvedValueOnce([
    { key: "dns", error: "permission denied" },
    { key: "connection" },
    { key: "systemProxy" },
  ]);
  await repair.run(["connection", "systemProxy", "dns"]);
  expect(repair.checks.value).toEqual({ connection: "fixed", systemProxy: "fixed", dns: "failed" });
  expect(repair.details.value.dns).toBe("permission denied");
  expect(repair.problemKeys.value).toEqual(["dns"]);
});
it("shows queued and in-progress actions while native work is pending", async () => {
  let finish!: (report: any) => void;
  fix.mockImplementationOnce(async (_keys, progress) => {
    progress("dns");
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  const task = repair.run(["connection", "systemProxy", "dns"]);
  expect(repair.checks.value).toEqual({ connection: "pending", systemProxy: "pending", dns: "fixing" });
  finish([{ key: "connection" }, { key: "systemProxy" }, { key: "dns" }]);
  await task;
  expect(repair.checks.value.dns).toBe("fixed");
});
