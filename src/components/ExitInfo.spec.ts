// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, type App } from "vue";
import ExitInfo from "./ExitInfo.vue";
import { cachedExitInfo, refreshExitInfo, type ExitInfo as Info } from "../lib/exit-info-cache";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../lib/settings-store", () => ({
  readClientSetting: vi.fn(async (_key, fallback) => fallback),
  writeClientSetting: vi.fn(async () => {}),
  acceptBoolean: vi.fn(),
  legacyBoolean: vi.fn(),
}));
const info = (country: string, viaProxy = true): Info => ({
  ip: "203.0.113.1",
  country,
  viaProxy,
  checkedAt: "2026-11-29T00:00:00Z",
  source: "test",
  geo: { city: country, region: "", timezone: "test", isp: "test", organization: "" },
});
let app: App | undefined;
const flush = async () => {
  for (let i = 0; i < 12; i++) await nextTick();
};
function mount(props: { connected: boolean; pending: boolean; networkKey: string }) {
  (window as any).__TAURI_INTERNALS__ = {};
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(() => h(ExitInfo, { ...props, locale: "zh-CN" }));
  app.mount(host);
  return host;
}
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = "";
  invoke.mockReset();
  vi.useRealTimers();
});

it("keeps the proxy cache through an intermediate idle state and queries only after handoff", async () => {
  vi.useFakeTimers();
  await refreshExitInfo("proxy:handoff", async () => info("SG"));
  await refreshExitInfo("direct:handoff", async () => info("CN", false));
  const props = reactive({ connected: true, pending: false, networkKey: "proxy:handoff" });
  const host = mount(props);
  await flush();
  expect(host.textContent).toContain("SG");
  props.pending = true;
  props.connected = false;
  props.networkKey = "direct:handoff";
  await flush();
  await vi.advanceTimersByTimeAsync(300_001);
  expect(invoke).not.toHaveBeenCalled();
  expect(host.textContent).toContain("SG");
  expect(host.textContent).not.toContain("CN");
  invoke.mockResolvedValue(info("GB"));
  props.connected = true;
  props.networkKey = "proxy:handoff";
  props.pending = false;
  await flush();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("get_exit_info", { viaProxy: true });
  expect(host.textContent).toContain("GB");
  invoke.mockResolvedValue(info("CN", false));
  props.connected = false;
  props.networkKey = "direct:handoff";
  await flush();
  expect(invoke).toHaveBeenLastCalledWith("get_exit_info", { viaProxy: false });
  expect(host.textContent).toContain("CN");
});

it("rejects a stale in-flight result and starts a fresh query even for the same node", async () => {
  let oldFinish!: (value: Info) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        oldFinish = resolve;
      })
  );
  const props = reactive({ connected: true, pending: false, networkKey: "proxy:stale" });
  const host = mount(props);
  await flush();
  props.pending = true;
  await flush();
  invoke.mockResolvedValue(info("SG"));
  props.pending = false;
  await flush();
  expect(invoke).toHaveBeenCalledTimes(2);
  oldFinish(info("CN", false));
  await flush();
  expect(host.textContent).toContain("SG");
  expect(cachedExitInfo("proxy:stale")?.country).toBe("SG");
});

it("does not load a direct cache when mounted during a switch", async () => {
  await refreshExitInfo("direct:mounting", async () => info("CN", false));
  const host = mount(reactive({ connected: false, pending: true, networkKey: "direct:mounting" }));
  await flush();
  expect(host.textContent).not.toContain("CN");
  expect(invoke).not.toHaveBeenCalled();
});
