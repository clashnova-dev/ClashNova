// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
import { useSettingsStore } from "./settings";
import { useConnectionStore } from "./connection";
import { useCoreStore } from "./core";
import { useSubscriptionsStore } from "./subscriptions";
import { confirmation } from "../lib/confirmation";
const client = {
  connection: { disconnect: vi.fn(), connect: vi.fn(), setMode: vi.fn() },
  profile: { save: vi.fn() },
  network: { flushDnsCache: vi.fn() },
  log: { read: vi.fn() },
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  );
  setActivePinia(createPinia());
  vi.spyOn(confirmation, "request").mockResolvedValue(true);
  const connection = useConnectionStore();
  vi.spyOn(connection, "bridge").mockResolvedValue(client as any);
  vi.spyOn(connection, "buildProfileConfig").mockReturnValue("{}");
  vi.spyOn(connection, "reconcileConnectionError").mockResolvedValue(undefined);
  useSubscriptionsStore().rawProfile = "{}";
  client.connection.disconnect.mockResolvedValue({ phase: "IDLE", message: "", logs: [] });
  client.connection.connect.mockResolvedValue({ phase: "CONNECTED", mode: "system", message: "", logs: [] });
  client.log.read.mockResolvedValue([]);
});
afterEach(() => {
  disposePinia(getActivePinia()!);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("reconnects a failed connection when explicitly repaired", async () => {
  useCoreStore().phase = "FAILED";
  expect(await useSettingsStore().repairNetwork(["connection"])).toEqual([{ key: "connection" }]);
  expect(client.connection.connect).toHaveBeenCalledWith("system");
  expect(useCoreStore().phase).toBe("CONNECTED");
  expect(useCoreStore().busy).toBe(false);
});
it("preserves intentional disconnection during proxy cleanup", async () => {
  expect(await useSettingsStore().repairNetwork(["systemProxy"])).toEqual([{ key: "systemProxy" }]);
  expect(client.connection.connect).not.toHaveBeenCalled();
});
it("propagates the real repair error and always releases the busy state", async () => {
  client.connection.disconnect.mockRejectedValueOnce(new Error("restore denied"));
  expect(await useSettingsStore().repairNetwork(["systemProxy"])).toEqual([
    { key: "systemProxy", error: "restore denied" },
  ]);
  expect(useSettingsStore().networkError).toBe("restore denied");
  expect(useCoreStore().busy).toBe(false);
});
it("does not treat confirmation cancellation as a failed repair", async () => {
  vi.mocked(confirmation.request).mockResolvedValue(false);
  expect(await useSettingsStore().repairNetwork()).toBeNull();
  expect(client.connection.disconnect).not.toHaveBeenCalled();
});
it("rejects reconnect without a profile before disconnecting", async () => {
  useSubscriptionsStore().rawProfile = "";
  useCoreStore().phase = "FAILED";
  expect(await useSettingsStore().repairNetwork(["connection"])).toEqual([
    { key: "connection", error: "native.importSubscriptionFirst" },
  ]);
  expect(client.connection.disconnect).not.toHaveBeenCalled();
});

it("DNS repair calls the native cache cleaner without touching the proxy", async () => {
  expect(await useSettingsStore().repairNetwork(["dns"])).toEqual([{ key: "dns" }]);
  expect(client.network.flushDnsCache).toHaveBeenCalledTimes(1);
  expect(client.connection.disconnect).not.toHaveBeenCalled();
});
it("one-click repair continues after DNS authorization fails and reports partial results", async () => {
  useCoreStore().phase = "CONNECTED";
  client.network.flushDnsCache.mockRejectedValueOnce(new Error("authorization declined"));
  const progress = vi.fn();
  const report = await useSettingsStore().repairNetwork(undefined, progress);
  expect(report).toEqual([
    { key: "dns", error: "authorization declined" },
    { key: "connection" },
    { key: "systemProxy" },
  ]);
  expect(client.connection.connect).toHaveBeenCalledTimes(1);
  expect(progress.mock.calls.map(c => c[0])).toEqual(["dns", "connection", "systemProxy"]);
  expect(useCoreStore().busy).toBe(false);
});
it("one-click repair clears DNS even when proxy restoration fails", async () => {
  client.connection.disconnect.mockRejectedValueOnce(new Error("restore denied"));
  expect(await useSettingsStore().repairNetwork()).toEqual([
    { key: "dns" },
    { key: "connection", error: "restore denied" },
    { key: "systemProxy", error: "restore denied" },
  ]);
  expect(client.network.flushDnsCache).toHaveBeenCalledTimes(1);
});
