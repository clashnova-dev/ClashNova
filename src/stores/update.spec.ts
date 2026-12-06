// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
const fixtures = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  invoke: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  close: vi.fn(),
  disconnect: vi.fn(),
  connect: vi.fn(),
  save: vi.fn(),
  toggle: vi.fn(),
}));
vi.mock("../lib/platform", () => ({ isNative: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixtures.invoke }));
vi.mock("@tauri-apps/plugin-updater", () => ({
  Update: class {
    version = "0.2.0";
    download = fixtures.download;
    install = fixtures.install;
    close = fixtures.close;
  },
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn(async () => {}) }));
vi.mock("../lib/settings-store", () => ({
  readClientSetting: async (key: string, fallback: unknown) => fixtures.values.get(key) ?? fallback,
  writeClientSetting: async (key: string, value: unknown) => {
    fixtures.values.set(key, value);
  },
}));
vi.mock("../lib/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("../lib/confirmation", () => ({ confirmation: { request: vi.fn(async () => true) } }));
vi.mock("./connection", () => ({
  useConnectionStore: () => ({
    bridge: async () => ({
      connection: {
        disconnect: fixtures.disconnect,
        connect: fixtures.connect,
        state: async () => ({ phase: useCoreStore().phase }),
      },
      profile: { save: fixtures.save },
    }),
    applySnapshot: (x: any) => {
      useCoreStore().phase = x.phase;
    },
    buildProfileConfig: () => '{"route":{}}',
    toggle: fixtures.toggle,
  }),
}));
import { useUpdateStore } from "./update";
import { useCoreStore } from "./core";
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fixtures.values.clear();
  setActivePinia(createPinia());
  fixtures.invoke.mockResolvedValue({ rid: 1, version: "0.2.0", currentVersion: "0.1.0", body: "notes", rawJson: {} });
  fixtures.download.mockResolvedValue(undefined);
  fixtures.install.mockResolvedValue(undefined);
  fixtures.close.mockResolvedValue(undefined);
  fixtures.disconnect.mockResolvedValue({ phase: "IDLE" });
  fixtures.connect.mockResolvedValue({ phase: "CONNECTED" });
  fixtures.save.mockResolvedValue(undefined);
});
afterEach(() => {
  useUpdateStore().stop();
  disposePinia(getActivePinia()!);
  vi.useRealTimers();
});
it("checks on startup and interval, and stops its timer on teardown", async () => {
  const update = useUpdateStore();
  await update.start();
  expect(fixtures.invoke).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15000);
  expect(fixtures.invoke).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6 * 3600000);
  expect(fixtures.invoke).toHaveBeenCalledTimes(2);
  expect(fixtures.close).toHaveBeenCalledTimes(1);
  update.stop();
  await vi.advanceTimersByTimeAsync(6 * 3600000);
  expect(fixtures.invoke).toHaveBeenCalledTimes(2);
});
it("proxy-only automatic checks never silently fall back to direct", async () => {
  fixtures.values.set("appUpdateSettings", {
    automatic: true,
    intervalHours: 1,
    viaProxy: true,
    endpoint: "",
    downloadBase: "",
  });
  const update = useUpdateStore();
  await update.start();
  await vi.advanceTimersByTimeAsync(15000);
  expect(fixtures.invoke).not.toHaveBeenCalled();
  useCoreStore().phase = "CONNECTED";
  await vi.advanceTimersByTimeAsync(3600000);
  expect(fixtures.invoke).toHaveBeenCalledWith("check_app_update", expect.objectContaining({ viaProxy: true }));
});
it("download failure preserves running connection and creates no resume marker", async () => {
  useCoreStore().phase = "CONNECTED";
  const update = useUpdateStore();
  await update.checkUpdates();
  fixtures.download.mockRejectedValueOnce(Error("signature mismatch"));
  await update.installUpdate();
  expect(fixtures.disconnect).not.toHaveBeenCalled();
  expect(fixtures.install).not.toHaveBeenCalled();
  expect(fixtures.values.has("appUpdateResume")).toBe(false);
  expect(useCoreStore().busy).toBe(false);
});
it("failed installer restores prior connection and clears durable intent", async () => {
  useCoreStore().phase = "CONNECTED";
  const update = useUpdateStore();
  await update.checkUpdates();
  fixtures.install.mockRejectedValueOnce(Error("install failed"));
  await update.installUpdate();
  expect(fixtures.disconnect).toHaveBeenCalledTimes(1);
  expect(fixtures.connect).toHaveBeenCalledTimes(1);
  expect(useCoreStore().connected).toBe(true);
  expect(useCoreStore().busy).toBe(false);
  expect(fixtures.values.get("appUpdateResume")).toBe(null);
});
it("resume is consumed once and disconnected users stay disconnected", async () => {
  fixtures.values.set("appUpdateResume", { connected: true, version: "0.2", at: Date.now() });
  const update = useUpdateStore();
  await update.start();
  await update.start();
  expect(fixtures.toggle).toHaveBeenCalledTimes(1);
  fixtures.values.set("appUpdateResume", { connected: false, version: "0.2", at: Date.now() });
  await update.start();
  expect(fixtures.toggle).toHaveBeenCalledTimes(1);
});
it("busy connection changes defer installation without disconnecting", async () => {
  const update = useUpdateStore();
  await update.checkUpdates();
  useCoreStore().busy = true;
  await update.installUpdate();
  expect(fixtures.download).not.toHaveBeenCalled();
  expect(fixtures.disconnect).not.toHaveBeenCalled();
});
it("a late check after teardown releases its native resource and does not repopulate the offer", async () => {
  const update = useUpdateStore();
  let resolve!: (value: any) => void;
  fixtures.invoke.mockImplementationOnce(() => new Promise(r => (resolve = r)));
  const request = update.checkUpdates();
  await vi.waitFor(() => expect(fixtures.invoke).toHaveBeenCalled());
  update.stop();
  resolve({ rid: 2, version: "0.3", currentVersion: "0.1", rawJson: {} });
  await request;
  expect(fixtures.close).toHaveBeenCalledTimes(1);
  expect(update.updateOffer).toBeNull();
  expect(update.checkingUpdates).toBe(false);
});
it("checking for a replacement offer blocks installation of the old resource", async () => {
  const update = useUpdateStore();
  await update.checkUpdates();
  let resolve!: (value: any) => void;
  fixtures.invoke.mockImplementationOnce(() => new Promise(r => (resolve = r)));
  const request = update.checkUpdates();
  await update.installUpdate();
  expect(fixtures.download).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(fixtures.invoke).toHaveBeenCalledTimes(2));
  resolve(null);
  await request;
  expect(update.updateOffer).toBeNull();
});
