import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
import { nextTick } from "vue";
import { confirmation } from "../lib/confirmation";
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
        validate: vi.fn(async () => {}),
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
    dropSelectedNode: () => {},
    withPersistSuspended: async (fn: () => unknown) => fn(),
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
      state: () => ({ probeStates: {}, probeSummary: "", probeErrors: {} }),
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
  vi.spyOn(confirmation, "request").mockResolvedValue(true);
  setActivePinia(createPinia());
  fixtures.values.clear();
  fixtures.file.contents = "[]";
  vi.clearAllMocks();
  fixtures.client.subscription.validate.mockReset().mockResolvedValue(undefined);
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
  // Stands in for reopening the app and restoring the edited content from the saved subscription
  // list.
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
  vi.restoreAllMocks();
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

it("粘贴 Clash 一键链接走统一入口，只保存真实地址并保留原文", async () => {
  const store = useSubscriptionsStore();
  store.newProfileUrl = `clash://install-config?url=${encodeURIComponent(profile.url)}&name=Imported`;
  fixtures.client.subscription.fetchDetails.mockResolvedValueOnce({ raw, userinfo: null });
  await store.addExternal();
  expect(store.profileError).toBe("");
  expect(fixtures.client.subscription.fetchDetails).toHaveBeenCalledWith(profile.url);
  const saved = JSON.parse(fixtures.file.contents)[0];
  expect(saved.name).toBe("Imported");
  expect(saved.url).toBe(profile.url);
  expect(saved.sourceRaw).toBe(raw);
});
it("非法一键导入目标不会下载或覆盖本地订阅", async () => {
  const store = useSubscriptionsStore();
  store.newProfileName = "Explicit";
  store.newProfileUrl = "clash://install-config?url=file:///etc/hosts";
  await store.addExternal();
  expect(store.profileError).toBe("deepLink.rejected");
  expect(fixtures.client.subscription.fetchDetails).not.toHaveBeenCalled();
  expect(fixtures.client.subscription.save).not.toHaveBeenCalled();
});

for (const operation of ["refresh", "edit", "info", "rules", "add"] as const) {
  it(`内核校验失败时 ${operation} 保留旧订阅、选择和在线连接`, async () => {
    const store = useSubscriptionsStore();
    const original = { ...profile, sourceRaw: raw };
    store.externalProfiles = [original];
    store.activeExternalId = profile.id;
    store.profileKind = "external";
    store.rawProfile = raw;
    fixtures.file.contents = JSON.stringify([original]);
    useCoreStore().phase = "CONNECTED";
    const before = fixtures.file.contents;
    fixtures.client.subscription.validate.mockRejectedValueOnce(new Error("native.configInvalid"));
    fixtures.client.subscription.fetchDetails.mockResolvedValue({ raw, userinfo: null });
    if (operation === "refresh") await store.refreshExternal(original);
    else if (operation === "edit")
      await expect(store.saveExternalEdit(profile.id, raw)).rejects.toThrow("native.configInvalid");
    else if (operation === "info")
      await expect(store.saveExternalInfo(profile.id, "Renamed", "https://example.test/new")).rejects.toThrow(
        "native.configInvalid"
      );
    else if (operation === "rules")
      await expect(store.saveExternalRules(profile.id, "[]")).rejects.toThrow("native.configInvalid");
    else {
      store.newProfileName = "New";
      store.newProfileUrl = profile.url;
      await store.addExternal();
      expect(store.profileError).toBe("native.configInvalid");
    }
    expect(fixtures.client.subscription.validate).toHaveBeenCalledTimes(1);
    expect(fixtures.client.subscription.save).not.toHaveBeenCalled();
    expect(fixtures.client.profile.save).not.toHaveBeenCalled();
    expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
    expect(store.rawProfile).toBe(raw);
    expect(store.activeExternalId).toBe(profile.id);
    expect(store.externalProfiles[0]).toEqual(original);
    expect(fixtures.file.contents).toBe(before);
    expect(useCoreStore().connected).toBe(true);
  });
}

it("TLS 设置按订阅保存、重载后应用；校验失败不改缓存和连接", async () => {
  const store = useSubscriptionsStore();
  const source = JSON.stringify({
    outbounds: [
      {
        type: "vless",
        tag: "N",
        server: "127.0.0.1",
        server_port: 443,
        tls: { enabled: true, utls: { enabled: true, fingerprint: "chrome" } },
      },
    ],
  });
  store.externalProfiles = [
    { ...profile, raw: source, sourceRaw: source },
    { ...profile, id: "other", raw: source },
  ];
  await store.activateExternal(store.externalProfiles[0]);
  await store.saveNodeTls(profile.id, "N", { fingerprint: "unsafe", fragment: "record_fragment" });
  const saved = JSON.parse(fixtures.file.contents);
  expect(saved[0].sourceRaw).toBe(source);
  expect(saved[0].raw).toBe(source);
  expect(saved[1].tlsOverrides).toBeUndefined();
  const updated = { ...saved[0], raw: source.replace("chrome", "safari") };
  store.externalProfiles = [updated];
  await store.activateExternal(updated);
  expect(JSON.parse(store.rawProfile).outbounds[0].tls).toEqual({
    enabled: true,
    fragment: false,
    record_fragment: true,
  });
  fixtures.client.subscription.validate.mockRejectedValueOnce(new Error("invalid TLS"));
  const previous = fixtures.file.contents;
  await expect(store.saveNodeTls(profile.id, "N", { fingerprint: "bad" })).rejects.toThrow("invalid TLS");
  expect(fixtures.file.contents).toBe(previous);
  expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
  fixtures.client.subscription.validate
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("invalid merge"));
  await expect(store.saveExternalEdit(profile.id, source)).rejects.toThrow("invalid merge");
  expect(fixtures.file.contents).toBe(previous);
  expect(store.externalProfiles[0].raw).toBe(updated.raw);
  expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
  await store.saveNodeTls(profile.id, "N", {});
  expect(JSON.parse(store.rawProfile).outbounds[0].tls.utls.fingerprint).toBe("safari");
});

it("provider 新配置未通过内核校验时不覆盖副本或中断连接", async () => {
  vi.useFakeTimers();
  const source = JSON.stringify({
    "proxy-providers": { remote: { type: "http", url: "https://example.test/provider", interval: 1 } },
    "proxy-groups": [{ name: "Proxy", type: "select", use: ["remote"] }],
    rules: ["MATCH,Proxy"],
  });
  const store = useSubscriptionsStore();
  const original = { ...profile, sourceRaw: source };
  store.externalProfiles = [original];
  store.activeExternalId = profile.id;
  store.profileKind = "external";
  store.rawProfile = raw;
  fixtures.file.contents = JSON.stringify([original]);
  useCoreStore().phase = "CONNECTED";
  fixtures.client.subscription.fetchProvider.mockResolvedValue(
    JSON.stringify({ proxies: [{ name: "new", type: "socks5" }] })
  );
  fixtures.client.subscription.convert.mockResolvedValue(
    JSON.stringify({ outbounds: [{ type: "socks", tag: "new", server: "127.0.0.1", server_port: 1080 }] })
  );
  fixtures.client.subscription.validate.mockRejectedValueOnce(new Error("native.configInvalid"));
  await nextTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixtures.client.subscription.validate).toHaveBeenCalledTimes(1);
  expect(fixtures.client.subscription.save).not.toHaveBeenCalled();
  expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
  expect(store.rawProfile).toBe(raw);
  expect(store.currentExternal).toEqual(original);
  expect(useCoreStore().connected).toBe(true);
});

it("旧缓存重新激活时先剔除失效节点且不修改源文件", async () => {
  const store = useSubscriptionsStore();
  const cached = {
    ...profile,
    sourceRaw: "original",
    raw: JSON.stringify({
      outbounds: [
        ...JSON.parse(raw).outbounds,
        { type: "invalid", tag: "old", server: "127.0.0.1", server_port: 9 },
        { type: "selector", tag: "select", outbounds: ["old", "node"], default: "old" },
      ],
    }),
  };
  fixtures.client.subscription.validate.mockImplementation(async (text: string) => {
    if (JSON.parse(text).outbounds.some((o: any) => o.type === "invalid")) throw "native.configInvalid";
  });
  await store.activateExternal(cached);
  expect(JSON.parse(store.rawProfile).outbounds.find((o: any) => o.tag === "select").outbounds).toEqual(["node"]);
  expect(cached.sourceRaw).toBe("original");
  expect(cached.raw).toContain("invalid");
});

it("rejects a navigation page returned with HTTP 200 without replacing the active profile", async () => {
  const store = useSubscriptionsStore();
  store.externalProfiles = [profile];
  store.activeExternalId = profile.id;
  store.rawProfile = raw;
  fixtures.client.subscription.fetchDetails.mockResolvedValueOnce({
    raw: "\uFEFF  <!DOCTYPE html><html><body>vmess://invalid</body></html>",
    userinfo: null,
  });
  await store.refreshExternal(profile);
  expect(useCoreStore().message).toBe("error.subscriptionPage");
  expect(store.externalProfiles).toEqual([profile]);
  expect(store.rawProfile).toBe(raw);
  expect(fixtures.client.subscription.convert).not.toHaveBeenCalled();
  expect(fixtures.client.subscription.save).not.toHaveBeenCalled();
  expect(fixtures.client.connection.disconnect).not.toHaveBeenCalled();
});
