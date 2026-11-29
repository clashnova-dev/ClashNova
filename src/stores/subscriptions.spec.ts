import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
import { nextTick } from "vue";
import { normalizeSubscription } from "../lib/subscription-normalize";
import { useSubscriptionsStore } from "./subscriptions";
import { useCoreStore } from "./core";
import { currentNotice, dismissNotice } from "../lib/notifications";

const fixtures = vi.hoisted(() => {
  const values = new Map<string, unknown>();
  const file = { contents: "[]" };
  return {
    values,
    file,
    client: {
      subscription: {
        save: vi.fn(async (data: string) => {
          file.contents = data;
        }),
        fetchDetails: vi.fn(),
        fetchProvider: vi.fn(),
        convert: vi.fn(),
      },
      profile: { save: vi.fn(async () => {}) },
      connection: {
        disconnect: vi.fn(async () => ({ phase: "IDLE" })),
        connect: vi.fn(async () => ({ phase: "CONNECTED" })),
      },
    },
  };
});
vi.mock("../lib/settings-store", () => ({
  openSettingsStore: async () => ({
    get: async (key: string) => fixtures.values.get(key),
    set: async (key: string, value: unknown) => {
      fixtures.values.set(key, value);
    },
    save: async () => {},
  }),
}));
vi.mock("./connection", () => ({
  useConnectionStore: () => ({
    bridge: async () => fixtures.client,
    buildProfileConfig: () => useSubscriptionsStore().rawProfile,
    applySnapshot: (value: any) => {
      useCoreStore().phase = value.phase;
    },
    cachedNode: (nodes: any[]) => nodes[0].id,
    cachedChain: () => [],
    cachedChainGroups: () => [],
  }),
}));
vi.mock("./account", async () => {
  const { defineStore } = await import("pinia");
  return { useAccountStore: defineStore("test-account", { state: () => ({ localMode: false }) }) };
});
vi.mock("./ui", async () => {
  const { defineStore } = await import("pinia");
  return { useUiStore: defineStore("test-ui", { state: () => ({ tab: "sub" }) }) };
});
vi.mock("./probe", async () => {
  const { defineStore } = await import("pinia");
  return {
    useProbeStore: defineStore("test-probe", {
      state: () => ({ probeStates: {}, probeSummary: "" }),
      actions: { cancelProbes() {} },
    }),
  };
});
vi.mock("./logs", () => ({ useLogsStore: () => ({ addActivity() {} }) }));
vi.mock("./window", () => ({ useWindowStore: () => ({ revealMain: async () => {} }) }));

const raw = JSON.stringify({
  outbounds: [{ type: "socks", tag: "node", server: "127.0.0.1", server_port: 1081 }],
  route: { rules: [] },
});
const profile = { id: "second", name: "Second", url: "https://example.test/sub", raw, updatedAt: "2026-11-29" };

beforeEach(() => {
  dismissNotice();
  setActivePinia(createPinia());
  fixtures.values.clear();
  fixtures.file.contents = "[]";
  vi.clearAllMocks();
});

it("混合 SSR 订阅保留完整源文件，保存可运行策略并提示不支持的节点", async () => {
  const source = `# original subscription\nproxies:\n  - {name: node, type: socks5}\n  - {name: probe-a, type: ssr}\nproxy-groups:\n  - {name: Proxy, type: select, proxies: [node, probe-a]}\nrules:\n  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve\n  - MATCH,Proxy\n`;
  const store = useSubscriptionsStore();
  store.newProfileName = "Mixed";
  store.newProfileUrl = profile.url;
  fixtures.client.subscription.fetchDetails.mockResolvedValueOnce({ raw: source, userinfo: null });
  fixtures.client.subscription.convert.mockResolvedValueOnce(raw);
  await store.addExternal();
  expect(store.profileError).toBe("");
  const saved = JSON.parse(fixtures.file.contents)[0];
  expect(saved.sourceRaw).toBe(source);
  expect(JSON.parse(saved.raw).outbounds.find((o: any) => o.tag === "Proxy").outbounds).toEqual(["node"]);
  expect(JSON.parse(saved.raw).route.rules).toEqual([
    { ip_cidr: ["192.168.0.0/16"], outbound: "direct" },
    { outbound: "Proxy" },
  ]);
  expect(currentNotice.value?.body).toContain("SSR");
  expect(currentNotice.value?.body).toContain("probe-a");
  dismissNotice();
});

it("拉取后保存原始文本和转换配置；失败的刷新不覆盖本地副本", async () => {
  const store = useSubscriptionsStore();
  store.newProfileName = "Second";
  store.newProfileUrl = profile.url;
  const source = `\n${raw}\n`;
  fixtures.client.subscription.fetchDetails.mockResolvedValue({ raw: source, userinfo: null });
  await store.addExternal();
  expect(store.profileError).toBe("");
  const persisted = JSON.parse(fixtures.file.contents)[0];
  expect(persisted.sourceRaw).toBe(source);
  expect(persisted.raw).not.toBe(source);
  expect(fixtures.values.get("activeSubscriptionId")).toBe(persisted.id);
  const before = fixtures.file.contents;
  fixtures.client.subscription.fetchDetails.mockRejectedValueOnce(new Error("offline"));
  await store.refreshExternal(store.externalProfiles[0]);
  expect(fixtures.file.contents).toBe(before);
});

it("修改已连接订阅规则后恢复相同模式；未连接时不自动连接", async () => {
  const store = useSubscriptionsStore();
  store.externalProfiles = [profile];
  await store.activateExternal(profile);
  const core = useCoreStore();
  core.phase = "CONNECTED";
  core.connectionMode = "tun";
  const rules = [{ domain: ["example.com"], action: "reject" }];
  await store.saveExternalRules(profile.id, JSON.stringify(rules));
  expect(fixtures.client.connection.disconnect).toHaveBeenCalledTimes(1);
  expect(fixtures.client.connection.connect).toHaveBeenCalledWith("tun");
  expect(core.connected).toBe(true);
  expect(JSON.parse(store.rawProfile).route.rules).toEqual(rules);
  core.phase = "IDLE";
  fixtures.client.connection.connect.mockClear();
  await store.saveExternalRules(profile.id, "[]");
  expect(fixtures.client.connection.connect).not.toHaveBeenCalled();
});

it("未启用订阅的规则修改不切换当前订阅", async () => {
  const store = useSubscriptionsStore();
  store.externalProfiles = [profile, { ...profile, id: "first" }];
  await store.activateExternal(profile);
  fixtures.client.profile.save.mockClear();
  await store.saveExternalRules("first", "[]");
  expect(store.activeExternalId).toBe("second");
  expect(fixtures.client.profile.save).not.toHaveBeenCalled();
});

it("编辑源文件原样持久化，重新读取后仍为编辑文本，运行配置另行生成", async () => {
  const store = useSubscriptionsStore();
  store.externalProfiles = [{ ...profile, sourceRaw: raw }];
  const source =
    "# source comment\r\noutbounds:\r\n  - type: socks\r\n    tag: edited\r\n    server: 127.0.0.1\r\n    server_port: 1081\r\n";
  await store.saveExternalEdit(profile.id, source);
  const saved = JSON.parse(fixtures.file.contents)[0];
  expect(saved.sourceRaw).toBe(source);
  expect(store.externalProfiles[0].sourceRaw).toBe(source);
  expect(JSON.parse(saved.raw).outbounds[0].tag).toBe("edited");
  expect(saved.raw).not.toBe(source);
  // 模拟重新打开应用，从已保存的订阅清单恢复编辑内容。
  setActivePinia(createPinia());
  const reopened = useSubscriptionsStore();
  reopened.externalProfiles = JSON.parse(fixtures.file.contents);
  expect(reopened.externalProfiles[0].sourceRaw).toBe(source);
});

it("源文件校验或落盘失败时不覆盖原源文件和运行配置", async () => {
  const store = useSubscriptionsStore();
  const original = { ...profile, sourceRaw: raw };
  store.externalProfiles = [original];
  fixtures.file.contents = JSON.stringify([original]);
  const before = fixtures.file.contents;
  await expect(store.saveExternalEdit(profile.id, '{"outbounds":[]}')).rejects.toThrow();
  expect(store.externalProfiles[0]).toEqual(original);
  expect(fixtures.file.contents).toBe(before);
  fixtures.client.subscription.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(store.saveExternalEdit(profile.id, `\n${raw}\n`)).rejects.toThrow("disk full");
  expect(store.externalProfiles[0]).toEqual(original);
  expect(fixtures.file.contents).toBe(before);
  expect(fixtures.client.profile.save).not.toHaveBeenCalled();
});

afterEach(() => {
  disposePinia(getActivePinia()!);
  vi.useRealTimers();
});

it("provider 周期更新只在内容变化时重载，失败保留原配置，销毁时取消计时器", async () => {
  vi.useFakeTimers();
  const source = JSON.stringify({
    "proxy-providers": { r: { type: "http", url: "https://example.test/nodes", interval: 1 } },
    "proxy-groups": [{ name: "g", type: "fallback", use: ["r"] }],
    rules: ["MATCH,g"],
  });
  const payload = (tag: string) =>
    JSON.stringify({ proxies: [{ name: tag, type: "socks5", server: "127.0.0.1", port: 1080 }] });
  const convert = async (text: string) =>
    JSON.stringify({
      outbounds: JSON.parse(text).proxies.map((p: any) => ({
        tag: p.name,
        type: "socks",
        server: p.server,
        server_port: p.port,
      })),
    });
  const previous = await normalizeSubscription(source, convert, undefined, async () => payload("old"));
  const store = useSubscriptionsStore();
  store.externalProfiles = [{ ...profile, raw: previous, sourceRaw: source }];
  store.activeExternalId = profile.id;
  store.profileKind = "external";
  store.rawProfile = previous;
  useCoreStore().phase = "CONNECTED";
  fixtures.client.subscription.convert.mockImplementation(convert);
  fixtures.client.subscription.fetchProvider
    .mockResolvedValueOnce(payload("old"))
    .mockResolvedValueOnce(payload("new"))
    .mockRejectedValueOnce(Error("offline"));
  await nextTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
  expect(fixtures.client.subscription.save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixtures.client.connection.disconnect).toHaveBeenCalledTimes(1);
  expect(fixtures.client.connection.connect).toHaveBeenCalledTimes(1);
  expect(JSON.parse(store.rawProfile).outbounds[0].tag).toBe("new");
  expect(store.currentExternal?.sourceRaw).toBe(source);
  const saved = fixtures.file.contents;
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixtures.file.contents).toBe(saved);
  expect(fixtures.client.connection.disconnect).toHaveBeenCalledTimes(1);
  store.$dispose();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fixtures.client.subscription.fetchProvider).toHaveBeenCalledTimes(3);
});

it("手动修改规则暂停 provider 更新，避免后台覆盖本地改动", async () => {
  vi.useFakeTimers();
  const store = useSubscriptionsStore();
  const source = JSON.stringify({
    "proxy-providers": { r: { type: "http", url: "https://example.test/nodes", interval: 1 } },
  });
  store.externalProfiles = [{ ...profile, sourceRaw: source }];
  store.activeExternalId = profile.id;
  store.profileKind = "external";
  store.rawProfile = raw;
  await store.saveExternalRules(profile.id, JSON.stringify([{ domain: ["local.test"], outbound: "direct" }]));
  expect(store.currentExternal?.providerAutoUpdate).toBe(false);
  expect(store.currentExternal?.sourceRaw).toBe(source);
  await nextTick();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fixtures.client.subscription.fetchProvider).not.toHaveBeenCalled();
  expect(JSON.parse(store.rawProfile).route.rules[0].domain).toEqual(["local.test"]);
});
