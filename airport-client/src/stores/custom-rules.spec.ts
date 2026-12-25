// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { nextTick } from "vue";
import { createPinia, setActivePinia, disposePinia, getActivePinia } from "pinia";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const fixture = vi.hoisted(() => ({
  invoke: vi.fn(),
  client: {
    connection: { setMode: vi.fn(), state: vi.fn(), disconnect: vi.fn(), connect: vi.fn() },
    profile: { save: vi.fn() },
    log: { read: vi.fn() },
  },
}));
vi.mock("../lib/platform", () => ({ isNative: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixture.invoke }));
vi.mock("@tauri-apps/plugin-log", () => ({ info: vi.fn(async () => {}) }));
vi.mock("../bridge", () => ({ createBridge: () => ({ bridge: async () => fixture.client }) }));
import { useCustomRulesStore } from "./custom-rules";
import { useConnectionStore } from "./connection";
import { useSubscriptionsStore } from "./subscriptions";
import { useNodesStore } from "./nodes";
import { useCoreStore } from "./core";
import { type CustomRuleSet } from "../lib/custom-rule-sets";
const entry: CustomRuleSet = {
  id: "office",
  name: "Office",
  enabled: true,
  source: "office.json",
  remote: false,
  size: 20,
  digest: "a".repeat(64),
  updatedAt: 1,
  intervalHours: 0,
  viaProxy: false,
  mode: "route",
  target: "direct",
  rules: [{ domain_suffix: ["office.test"] }],
};
beforeEach(() => {
  vi.clearAllMocks();
  fixture.invoke.mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  setActivePinia(createPinia());
  useCustomRulesStore().ready = true;
  useNodesStore().selectedNode = "node";
  useSubscriptionsStore().profileKind = "external";
  useSubscriptionsStore().rawProfile = JSON.stringify({
    outbounds: [
      { type: "selector", tag: "select", outbounds: ["node"] },
      { type: "socks", tag: "node", server: "127.0.0.1", server_port: 1080 },
    ],
    route: { final: "select", rules: [{ domain: ["old.test"], outbound: "node" }] },
  });
  fixture.client.connection.state.mockResolvedValue({ phase: "CONNECTED", message: "", logs: [] });
  fixture.client.connection.setMode.mockResolvedValue(undefined);
  fixture.client.log.read.mockResolvedValue([]);
  fixture.client.profile.save.mockResolvedValue(undefined);
});
afterEach(() => {
  useCustomRulesStore().stop();
  disposePinia(getActivePinia()!);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("failed settings write never applies a new runtime configuration", async () => {
  const rules = useCustomRulesStore();
  vi.spyOn(rules, "persist").mockRejectedValueOnce(Error("disk full"));
  await expect(useConnectionStore().commitCustomRuleSets([entry])).rejects.toThrow("disk full");
  expect(rules.entries).toEqual([]);
  expect(fixture.client.profile.save).not.toHaveBeenCalled();
  expect(useCoreStore().busy).toBe(false);
});
it("failed online reload rolls settings and runtime configuration back", async () => {
  useCoreStore().phase = "CONNECTED";
  fixture.client.connection.setMode.mockRejectedValueOnce(Error("reload failed"));
  const rules = useCustomRulesStore();
  await expect(useConnectionStore().commitCustomRuleSets([entry])).rejects.toThrow("reload failed");
  expect(rules.entries).toEqual([]);
  expect(fixture.client.connection.setMode).toHaveBeenCalledTimes(2);
  expect(fixture.client.connection.setMode.mock.calls[0][1]).toContain("office.test");
  expect(fixture.client.connection.setMode.mock.calls[1][1]).not.toContain("office.test");
  expect(useCoreStore().busy).toBe(false);
});
it("successful commit persists independently and deletion restores subscription rules", async () => {
  const connection = useConnectionStore(),
    rules = useCustomRulesStore();
  await connection.commitCustomRuleSets([entry]);
  expect(rules.entries).toEqual([entry]);
  expect(connection.buildProfileConfig()).toContain("office.test");
  await connection.commitCustomRuleSets([]);
  expect(connection.buildProfileConfig()).not.toContain("office.test");
  expect(connection.buildProfileConfig()).toContain("old.test");
});
it("a failed rollback write still attempts to restore the previous runtime", async () => {
  useCoreStore().phase = "CONNECTED";
  fixture.client.connection.setMode.mockRejectedValueOnce(Error("reload failed"));
  const rules = useCustomRulesStore();
  const persist = rules.persist.bind(rules);
  vi.spyOn(rules, "persist").mockImplementationOnce(persist).mockRejectedValueOnce(Error("rollback disk full"));
  await expect(useConnectionStore().commitCustomRuleSets([entry])).rejects.toThrow("reload failed; rollback disk full");
  expect(fixture.client.connection.setMode).toHaveBeenCalledTimes(2);
  expect(fixture.client.connection.setMode.mock.calls[1][1]).not.toContain("office.test");
  expect(useCoreStore().busy).toBe(false);
});
it("unchanged remote content advances its timestamp without reloading the core", async () => {
  const rules = useCustomRulesStore();
  rules.entries = [{ ...entry, remote: true, source: "https://example.test/rules" }];
  const before = rules.entries[0];
  fixture.invoke.mockImplementation(async command => (command === "import_custom_rules" ? { ...before } : undefined));
  await rules.refresh(entry.id);
  expect(rules.entries[0].updatedAt).toBeGreaterThan(before.updatedAt);
  expect(fixture.client.connection.setMode).not.toHaveBeenCalled();
});
it("teardown and restart discard an earlier refresh without overwriting persisted data", async () => {
  const rules = useCustomRulesStore();
  rules.entries = [{ ...entry, remote: true }];
  let resolve!: (value: any) => void;
  fixture.invoke.mockImplementationOnce(() => new Promise(r => (resolve = r)));
  const persist = vi.spyOn(rules, "persist");
  const request = rules.refresh(entry.id);
  rules.stop();
  rules.start();
  resolve({ ...entry, digest: "b".repeat(64) });
  await request;
  expect(persist).not.toHaveBeenCalled();
  expect(rules.entries[0].digest).toBe(entry.digest);
});
it("imports text through the shared parser and validates it before returning an asset", async () => {
  const rules = useCustomRulesStore();
  fixture.invoke.mockImplementation(async command =>
    command === "import_custom_rules"
      ? {
          source: "rules.yaml",
          size: 40,
          digest: "a".repeat(64),
          text: "payload: ['+.example.test']",
        }
      : undefined
  );
  const asset = await rules.importFile();
  expect(asset?.rules).toEqual([{ domain_suffix: ["example.test"] }]);
  const config = JSON.parse(fixture.invoke.mock.calls.find(call => call[0] === "validate_subscription")![1].config);
  expect(config.route.rule_set[0].rules).toEqual(asset?.rules);
  expect(rules.entries).toEqual([]);
});
it("a core validation failure cannot return or persist a partially valid import", async () => {
  const rules = useCustomRulesStore();
  fixture.invoke.mockImplementation(async command => {
    if (command === "import_custom_rules")
      return { source: "rules.list", size: 30, digest: "a".repeat(64), text: "DOMAIN-REGEX,[" };
    throw Error("invalid regex");
  });
  await expect(rules.importFile()).rejects.toThrow("invalid regex");
  expect(rules.entries).toEqual([]);
  expect(fixture.client.profile.save).not.toHaveBeenCalled();
});

it("saved imports survive fresh stores, rebuild all routes, and keep a disabled rule disabled", async () => {
  const directory = mkdtempSync(join(tmpdir(), "clashnova-rule-reload-"));
  const path = join(directory, "settings.json");
  writeFileSync(path, "{}");
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const profile = useSubscriptionsStore().rawProfile;
  // The IPC boundary is simulated and the state is read from a temporary file only. After Pinia is
  // rebuilt, neither the old store nor an in-memory cache is reused.
  fixture.invoke.mockImplementation(async (command, args) => {
    if (command === "get_client_setting") return JSON.parse(readFileSync(path, "utf8"))[args.key];
    if (command === "set_client_setting") {
      const data = JSON.parse(readFileSync(path, "utf8"));
      data[args.key] = args.value;
      writeFileSync(path, JSON.stringify(data));
    }
  });
  async function reopen() {
    // Wait for this round's Vue watchers and async actions to finish before tearing the context
    // down, which stands in for the process exiting.
    await new Promise(resolve => setTimeout(resolve, 0));
    useCustomRulesStore().stop();
    disposePinia(getActivePinia()!);
    setActivePinia(createPinia());
    useNodesStore().selectedNode = "node";
    useSubscriptionsStore().profileKind = "external";
    useSubscriptionsStore().rawProfile = profile;
    const restored = useCustomRulesStore();
    expect(restored.ready).toBe(false);
    expect(() => useConnectionStore().buildProfileConfig()).toThrow("error.preferencesNotSaved");
    await restored.load();
    return restored;
  }
  try {
    const entries = [
      ["01-proxy-services.json", "proxy", "select"],
      ["02-direct-domestic.json", "direct", "direct"],
      ["03-block-test.json", "block", "reject"],
    ].map(([filename, id, target]) => ({
      ...entry,
      id,
      name: filename,
      source: filename,
      target,
      rules: JSON.parse(readFileSync(join(process.cwd(), "testdata", "manual-rule-sets", filename), "utf8")).rules,
    }));
    await useCustomRulesStore().save(entries);
    const saved = readFileSync(path, "utf8");
    const restored = await reopen();
    expect(restored.entries).toEqual(entries);
    expect(readFileSync(path, "utf8")).toBe(saved);
    const config = JSON.parse(useConnectionStore().buildProfileConfig());
    expect(config.route.rules.filter((rule: any) => rule.rule_set?.[0]?.startsWith("clashnova-user-"))).toEqual([
      { rule_set: ["clashnova-user-proxy"], outbound: "select" },
      { rule_set: ["clashnova-user-direct"], outbound: "direct" },
      { rule_set: ["clashnova-user-block"], action: "reject" },
    ]);
    for (const item of entries) {
      expect(config.route.rule_set.find((rule: any) => rule.tag === `clashnova-user-${item.id}`).rules).toEqual(
        item.rules
      );
    }
    await restored.save(restored.entries.map(item => ({ ...item, enabled: item.id !== "block" })));
    await reopen();
    expect(useCustomRulesStore().entries.find(item => item.id === "block")?.enabled).toBe(false);
    expect(useConnectionStore().buildProfileConfig()).not.toContain("clashnova-user-block");
    expect(fixture.invoke.mock.calls.some(([command]) => command === "import_custom_rules")).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("a failed reload blocks profile generation and never overwrites the saved rules", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  useCustomRulesStore().ready = false;
  fixture.invoke.mockRejectedValueOnce(Error("read failed"));
  await expect(useCustomRulesStore().load()).rejects.toThrow("read failed");
  expect(useCustomRulesStore().ready).toBe(false);
  expect(() => useConnectionStore().buildProfileConfig()).toThrow("error.preferencesNotSaved");
  expect(fixture.invoke.mock.calls.some(([command]) => command === "set_client_setting")).toBe(false);
  expect(fixture.client.profile.save).not.toHaveBeenCalled();
});

it("a late tray IPC reply cannot retry after its store is disposed", async () => {
  vi.useFakeTimers();
  let complete!: (applied: boolean) => void;
  fixture.invoke.mockImplementation(command =>
    command === "sync_tray" ? new Promise(resolve => (complete = resolve)) : Promise.resolve()
  );
  useConnectionStore();
  useCoreStore().phase = "CONNECTED";
  await nextTick();
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  const calls = fixture.invoke.mock.calls.filter(([command]) => command === "sync_tray").length;
  disposePinia(getActivePinia()!);
  try {
    complete(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.invoke.mock.calls.filter(([command]) => command === "sync_tray")).toHaveLength(calls);
  } finally {
    vi.useRealTimers();
    setActivePinia(createPinia());
  }
});
