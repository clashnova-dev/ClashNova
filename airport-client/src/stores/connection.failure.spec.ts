// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
import { nextTick } from "vue";
const fixture = vi.hoisted(() => ({
  prepare: vi.fn(),
  client: {
    connection: { connect: vi.fn(), disconnect: vi.fn(), state: vi.fn() },
    network: { inspectProxyPort: vi.fn(), proxyDiagnostics: vi.fn() },
    profile: { save: vi.fn() },
    log: { read: vi.fn() },
  },
}));
vi.mock("../bridge", () => ({ createBridge: () => ({ bridge: async () => fixture.client }) }));
vi.mock("../lib/connection-startup", () => ({ prepareConnection: fixture.prepare }));
vi.mock("@tauri-apps/plugin-log", () => ({ info: vi.fn(async () => {}) }));
import { useConnectionStore } from "./connection";
import { useCoreStore } from "./core";
import { currentNotice, dismissNotice, notifications } from "../lib/notifications";
const idle = { phase: "IDLE" as const, message: "", logs: [] };
const failed = { phase: "FAILED" as const, message: "test connection refused", logs: [] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  setActivePinia(createPinia());
  fixture.prepare.mockResolvedValue(undefined);
  fixture.client.connection.state.mockResolvedValue(idle);
  fixture.client.connection.disconnect.mockResolvedValue(idle);
  fixture.client.network.inspectProxyPort.mockResolvedValue(null);
  fixture.client.log.read.mockResolvedValue([]);
});
afterEach(async () => {
  await nextTick();
  dismissNotice();
  disposePinia(getActivePinia()!);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("a returned FAILED snapshot shows a toast even without an IPC rejection", async () => {
  const notify = vi.spyOn(notifications, "show");
  fixture.client.connection.connect.mockResolvedValue(failed);
  const connection = useConnectionStore();
  await connection.toggle();
  expect(currentNotice.value?.body).toBe(failed.message);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: failed.message, kind: "error", native: false }));
  expect(useCoreStore().busy).toBe(false);
});
it("a rejected connect preserves the reason when reconciling state also fails", async () => {
  fixture.client.connection.connect.mockRejectedValue(Error("test listener failed"));
  fixture.client.connection.state.mockRejectedValue(Error("state unavailable"));
  const connection = useConnectionStore();
  await connection.toggle();
  expect(currentNotice.value?.body).toBe("test listener failed");
});
it("preparation failures are shown before the backend connect is called", async () => {
  fixture.prepare.mockRejectedValue(Error("test invalid configuration"));
  const connection = useConnectionStore();
  await connection.toggle();
  expect(currentNotice.value?.body).toBe("test invalid configuration");
  expect(fixture.client.connection.connect).not.toHaveBeenCalled();
});
it("duplicate snapshots stay dismissed, but immediate retry shows the same error again", async () => {
  const notify = vi.spyOn(notifications, "show");
  const connection = useConnectionStore();
  connection.applySnapshot(failed);
  dismissNotice();
  connection.applySnapshot(failed);
  expect(currentNotice.value).toBeNull();
  expect(notify).toHaveBeenCalledTimes(1);
  fixture.client.connection.connect.mockResolvedValue(failed);
  await connection.toggle();
  expect(currentNotice.value?.body).toBe(failed.message);
  expect(notify).toHaveBeenCalledTimes(2);
});
it("missing backend detail uses a readable fallback", () => {
  const connection = useConnectionStore();
  connection.applySnapshot({ ...failed, message: "" });
  expect(currentNotice.value?.body).toBe("No error details were received. Check the logs for more information.");
});
it("explicit cancellation is not reported as connection failure", async () => {
  const notify = vi.spyOn(notifications, "show");
  fixture.client.connection.connect.mockRejectedValue(Error("native.connectCancelled"));
  const connection = useConnectionStore();
  await connection.toggle();
  expect(currentNotice.value).toBeNull();
  expect(notify).not.toHaveBeenCalled();
});
it("cancelling an in-flight connect suppresses a late failure snapshot", async () => {
  let finish!: (value: typeof failed) => void;
  fixture.client.connection.connect.mockImplementation(() => new Promise(resolve => (finish = resolve)));
  const connection = useConnectionStore();
  const connecting = connection.toggle();
  await vi.waitFor(() => expect(fixture.client.connection.connect).toHaveBeenCalled());
  await connection.toggle();
  finish(failed);
  await connecting;
  connection.applySnapshot(failed);
  expect(currentNotice.value).toBeNull();
});
it("an IPC rejection and FAILED snapshot from one attempt only show one toast", async () => {
  const notify = vi.spyOn(notifications, "show");
  fixture.client.connection.connect.mockRejectedValue(Error(failed.message));
  fixture.client.connection.state.mockResolvedValue(failed);
  await useConnectionStore().toggle();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(currentNotice.value?.body).toBe(failed.message);
});
it("a successful snapshot does not create an error toast", () => {
  useConnectionStore().applySnapshot({ phase: "CONNECTED", message: "", logs: [] });
  expect(currentNotice.value).toBeNull();
});
