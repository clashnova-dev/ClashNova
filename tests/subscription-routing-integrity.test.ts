import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { parseSingBoxProfile, normalizeLegacyDns } from "../src/lib/profiles.ts";
import { configureSelection, selectionPlan, preferredNode } from "../src/lib/automatic-selection.ts";
import { createServer } from "node:net";
import { createSocket } from "node:dgram";
import { request } from "node:http";
import { once } from "node:events";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const node = (tag: string) => ({
  type: "shadowsocks",
  tag,
  server: "127.0.0.1",
  server_port: 9,
  method: "aes-128-gcm",
  password: "fixture",
});

test("原生 select 的成员/默认项保留，重复解析稳定，失效缓存遵循默认项", () => {
  const selector = { type: "selector", tag: "select", outbounds: ["B", "direct"], default: "B" };
  const raw = JSON.stringify({
    outbounds: [node("A"), node("B"), selector, { type: "direct", tag: "direct" }],
    route: { final: "select" },
  });
  const { config, nodes } = parseSingBoxProfile(raw);
  assert.deepEqual(
    (config.outbounds as any[]).find(o => o.tag === "select"),
    selector
  );
  assert.deepEqual(parseSingBoxProfile(JSON.stringify(config)).config, config);
  assert.equal(preferredNode(config, "A", nodes), "B");
  assert.equal(preferredNode(config, "", nodes), "B");
  assert.throws(() => configureSelection(config, "A", nodes, true), /selectedNodeMissing/);
});

test("嵌套主出口按成员路径选择，独立策略与自动组不被改写", () => {
  const config: any = {
    outbounds: [
      node("A"),
      node("B"),
      { type: "selector", tag: "select", outbounds: ["A", "B"], default: "A" },
      { type: "selector", tag: "Proxy", outbounds: ["Region"], default: "Region" },
      { type: "selector", tag: "Region", outbounds: ["A", "B"], default: "A" },
      { type: "selector", tag: "Media", outbounds: ["A", "B"], default: "A" },
    ],
    route: { rules: [{ domain: ["media.test"], outbound: "Media" }, { outbound: "Proxy" }], final: "select" },
  };
  assert.deepEqual(configureSelection(config, "B", [], true), [
    { selector: "Region", tag: "B" },
    { selector: "Proxy", tag: "Region" },
  ]);
  assert.equal(config.outbounds.find((o: any) => o.tag === "Region").default, "B");
  assert.equal(config.outbounds.find((o: any) => o.tag === "Media").default, "A");
  assert.deepEqual(config.route.rules, [{ domain: ["media.test"], outbound: "Media" }, { outbound: "Proxy" }]);
  config.route = { rules: [], final: "select" };
  configureSelection(config, "B", [], true);
  assert.equal(config.outbounds.find((o: any) => o.tag === "select").default, "B");
});

test("rcode 迁移保留条件和最终响应，不能回落普通 DNS，非法旧地址拒绝", () => {
  for (const [old, rcode] of Object.entries({
    success: "NOERROR",
    refused: "REFUSED",
    name_error: "NXDOMAIN",
    server_failure: "SERVFAIL",
    format_error: "FORMERR",
    not_implemented: "NOTIMP",
  })) {
    const dns: any = {
      servers: [
        { tag: "block", address: `rcode://${old}` },
        { tag: "normal", address: "local" },
      ],
      rules: [
        { type: "logical", mode: "and", rules: [{ domain: ["ads.test"] }], server: "block", disable_cache: true },
      ],
      final: "normal",
    };
    normalizeLegacyDns(dns);
    assert.deepEqual(dns.rules[0], {
      type: "logical",
      mode: "and",
      rules: [{ domain: ["ads.test"] }],
      disable_cache: true,
      action: "predefined",
      rcode,
    });
    assert.deepEqual(dns.servers, [{ type: "local", tag: "normal" }]);
    const before = structuredClone(dns);
    normalizeLegacyDns(dns);
    assert.deepEqual(dns, before);
  }
  for (const final of [undefined, "block"]) {
    const dns: any = { servers: [{ tag: "block", address: "rcode://success" }], ...(final ? { final } : {}) };
    normalizeLegacyDns(dns);
    assert.deepEqual(dns.rules, [{ action: "predefined", rcode: "NOERROR" }]);
    assert.equal(dns.final, undefined);
  }
  assert.throws(() => normalizeLegacyDns({ servers: [{ address: "rcode://typo" }] }));
  assert.throws(() => normalizeLegacyDns({ servers: [{ address: "unknown://dns" }] }));
});

const triple =
  process.platform === "darwin"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
    : process.platform === "win32"
      ? "x86_64-pc-windows-msvc.exe"
      : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
const core = process.env.CLASHNOVA_TEST_CORE ?? resolve(`src-tauri/binaries/airport-core-${triple}`);
const converter = process.env.CLASHNOVA_TEST_CONVERTER ?? resolve(`src-tauri/binaries/sing-box-sub-${triple}`);
const exec = promisify(execFile);
async function sidecarsReady(t: { skip: (message?: string) => void }, ...paths: string[]) {
  try {
    for (const path of paths) await access(path);
  } catch (error) {
    if (process.env.CLASHNOVA_TEST_CORE || process.env.CLASHNOVA_TEST_CONVERTER) throw error;
    t.skip("先执行 prepare:sidecars");
    return false;
  }
  return true;
}
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const value = (s.address() as any).port;
  await new Promise<void>(r => s.close(() => r()));
  return value;
}
async function running(config: any, dir: string, action: (port: number) => Promise<void>) {
  const p = await port();
  config.inbounds = [{ type: "mixed", listen: "127.0.0.1", listen_port: p }];
  config.log = { level: "debug" };
  const path = join(dir, "runtime.json");
  await writeFile(path, JSON.stringify(config));
  const child = spawn(core, ["run", "-c", path]);
  const closed = once(child, "close");
  let logs = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(logs || "startup timeout")), 5000);
      child.once("error", e => {
        clearTimeout(timer);
        reject(e);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error(logs));
      });
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", chunk => {
          logs += chunk;
          if (logs.includes("sing-box started")) {
            clearTimeout(timer);
            resolve();
          }
        });
    });
    await action(p);
    return logs;
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  }
}
async function visit(port: number, host = "127.0.0.1") {
  await new Promise<void>(resolve => {
    const req = request({ host: "127.0.0.1", port, path: `http://${host}/`, agent: false }, res => {
      res.resume();
      res.on("end", resolve);
    });
    req.on("error", () => resolve());
    req.setTimeout(2000, () => req.destroy());
    req.end();
  });
}

test("真实内核：Clash 主策略组冷启动和 API 热切换都使用 B，独立 Media 仍用 A", { timeout: 15000 }, async t => {
  if (!(await sidecarsReady(t, core, converter))) return;
  const dir = await mkdtemp(join(tmpdir(), "clashnova-selection-regression-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hits: Record<string, number> = { A: 0, B: 0 };
  const servers: Record<string, ReturnType<typeof createServer>> = {};
  for (const tag of ["A", "B"]) {
    const s = createServer(socket => {
      hits[tag]++;
      socket.destroy();
    });
    servers[tag] = s;
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    t.after(() => new Promise<void>(r => s.close(() => r())));
  }
  const group = "Proxy / 主出口";
  const source = {
    proxies: ["A", "B"].map(name => ({
      name,
      type: "ss",
      server: "127.0.0.1",
      port: (servers[name].address() as any).port,
      cipher: "aes-128-gcm",
      password: "fixture",
    })),
    "proxy-groups": [
      { name: group, type: "select", proxies: ["A", "B"] },
      { name: "Media", type: "select", proxies: ["A", "B"] },
    ],
    rules: ["DOMAIN,media.test,Media", `MATCH,${group}`],
  };
  const normalized = await normalizeSubscription(JSON.stringify(source), async raw => {
    const path = join(dir, "source.txt"),
      out = join(dir, "nodes.json");
    await writeFile(path, raw);
    await exec(converter, [path, "--only-nodes", "--out", out]);
    return JSON.stringify({ outbounds: JSON.parse(await readFile(out, "utf8")) });
  });
  const { config, nodes } = parseSingBoxProfile(normalized);
  const apiPort = await port();
  config.experimental = { clash_api: { external_controller: `127.0.0.1:${apiPort}`, secret: "fixture-secret" } };
  await running(config, dir, async proxyPort => {
    await visit(proxyPort);
    assert.deepEqual(hits, { A: 1, B: 0 });
    for (const change of selectionPlan(config, "B")) {
      const response = await fetch(`http://127.0.0.1:${apiPort}/proxies/${encodeURIComponent(change.selector)}`, {
        method: "PUT",
        headers: { Authorization: "Bearer fixture-secret", "Content-Type": "application/json" },
        body: JSON.stringify({ name: change.tag }),
      });
      assert.equal(response.status, 204);
    }
    await visit(proxyPort);
    assert.deepEqual(hits, { A: 1, B: 1 });
    await visit(proxyPort, "media.test");
    assert.deepEqual(hits, { A: 2, B: 1 });
  });
  delete config.experimental;
  configureSelection(config, "B", nodes, true);
  await running(config, dir, async p => {
    await visit(p);
    assert.deepEqual(hits, { A: 2, B: 2 });
  });
});

test("真实内核：旧 rcode DNS 拦截不会向普通解析器发出任何请求", { timeout: 10000 }, async t => {
  if (!(await sidecarsReady(t, core))) return;
  const dir = await mkdtemp(join(tmpdir(), "clashnova-rcode-regression-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dns = createSocket("udp4");
  let queries = 0;
  dns.on("message", (msg, peer) => {
    queries++;
    const answer = Buffer.from(msg);
    answer.writeUInt16BE(0x8183, 2);
    dns.send(answer, peer.port, peer.address);
  });
  dns.bind(0, "127.0.0.1");
  await once(dns, "listening");
  t.after(() => dns.close());
  const config: any = parseSingBoxProfile(
    JSON.stringify({
      outbounds: [node("A"), { type: "block", tag: "blocked" }],
      dns: {
        servers: [
          { tag: "block", address: "rcode://success" },
          { tag: "normal", address: `udp://127.0.0.1:${dns.address().port}` },
        ],
        rules: [{ domain: ["ads.test"], server: "block" }],
        final: "normal",
      },
      route: { rules: [{ action: "resolve" }, { outbound: "blocked" }] },
    })
  ).config;
  const logs = await running(config, dir, p => visit(p, "ads.test"));
  assert.equal(queries, 0);
  assert.doesNotMatch(logs, /transport not found/);
  assert.match(logs, /predefined/);
});

test("1.15 独立 DNS 缓存迁移不删除规则策略、地址过滤和逻辑条件", () => {
  const rules = [
    {
      type: "logical",
      mode: "and",
      rules: [{ domain: ["fixture.test"] }, { ip_is_private: true }],
      server: "local",
      strategy: "ipv4_only",
    },
    { rule_set: ["private"], rule_set_ip_cidr_accept_empty: true, server: "local" },
  ];
  const config = {
    outbounds: [node("A")],
    dns: { independent_cache: true, servers: [{ type: "local", tag: "local" }], rules },
    route: { rule_set: [{ type: "inline", tag: "private", rules: [{ ip_cidr: ["10.0.0.0/8"] }] }] },
  };
  const result = parseSingBoxProfile(JSON.stringify(config)).config as any;
  assert.equal("independent_cache" in result.dns, false);
  assert.deepEqual(result.dns.rules, rules);
  assert.deepEqual(parseSingBoxProfile(JSON.stringify(result)).config, result);
});

test("混合订阅：内核拒绝的节点、依赖和默认项会清理，失效规则不回落直连", async t => {
  if (!(await sidecarsReady(t, core))) return;
  const dir = await mkdtemp(join(tmpdir(), "nova-skip-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = {
    outbounds: [
      node("A"),
      { ...node("bad"), method: "invalid-cipher" },
      { ...node("hop"), detour: "bad" },
      { type: "selector", tag: "empty", outbounds: ["hop"] },
      { type: "selector", tag: "Main", outbounds: ["empty", "A", "bad"], default: "bad" },
    ],
    route: {
      final: "Main",
      rules: [
        { domain: ["blocked.test"], outbound: "empty" },
        { domain: ["example.test"], outbound: "bad" },
      ],
    },
  };
  const validate = async (raw: string) => {
    const file = join(dir, "profile.json");
    await writeFile(file, raw);
    try {
      await exec(core, ["check", "-c", file]);
    } catch {
      throw "native.configInvalid";
    }
  };
  const notices: string[][] = [];
  const raw = await normalizeSubscription(
    JSON.stringify(config),
    async () => "unused",
    names => notices.push(names),
    undefined,
    validate
  );
  assert.deepEqual(notices, [["bad", "hop"]]);
  const parsed = JSON.parse(raw);
  assert.deepEqual(
    parsed.outbounds.find((o: any) => o.tag === "Main"),
    { type: "selector", tag: "Main", outbounds: ["A"] }
  );
  assert.deepEqual(parsed.route.rules, [
    { domain: ["blocked.test"], action: "reject" },
    { domain: ["example.test"], action: "reject" },
  ]);
  assert.deepEqual(
    parseSingBoxProfile(raw).nodes.map(n => n.id),
    ["A"]
  );
  // 末尾添加可实际访问的直连目标作对照，区分被规则阻断和请求本身不可达。
  let hits = 0;
  const local = createServer(socket => {
    hits++;
    socket.destroy();
  });
  local.listen(0, "127.0.0.1");
  await once(local, "listening");
  t.after(() => new Promise<void>(resolve => local.close(() => resolve())));
  const address = "127.0.0.1:" + (local.address() as any).port;
  parsed.route.rules[0] = { ip_cidr: ["127.0.0.1/32"], action: parsed.route.rules[0].action };
  parsed.route.rules.push({ outbound: "direct" });
  await running(parsed, dir, async p => {
    await visit(p, address);
    assert.equal(hits, 0);
  });
  parsed.route.rules.shift();
  await running(parsed, dir, async p => {
    await visit(p, address);
    assert.equal(hits, 1);
  });
});

test("系统错误不重试，规则错误不能被误诊为坏节点", async () => {
  const source = JSON.stringify({ outbounds: [node("A"), node("B")], route: { final: "missing" } });
  for (const failure of ["native.converterTimeout", "native.configInvalid"]) {
    let checks = 0;
    await assert.rejects(
      normalizeSubscription(
        source,
        async () => "unused",
        () => assert.fail(),
        undefined,
        async raw => {
          checks++;
          if (JSON.parse(raw).route) throw failure;
        }
      ),
      e => e === failure
    );
    assert.equal(checks, failure === "native.converterTimeout" ? 1 : 2);
  }
});

test("SOCKS4、REALITY 文本及混合 TLS 选项经过真实转换器", async t => {
  if (!(await sidecarsReady(t, core, converter))) return;
  const dir = await mkdtemp(join(tmpdir(), "nova-clash-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const networks = ["tcp#备注", "tcp%23tag", "tcp%2523tag", "none", "tcp-extra", "xhttp#tag"];
  const variants = networks.map((network, i) =>
    JSON.stringify({
      name: "vision" + i,
      type: "vless",
      server: "127.0.0.1",
      port: 443,
      network,
      uuid: "00000000-0000-4000-8000-000000000001",
      tls: true,
      servername: "example.test",
      flow: "xtls-rprx-vision",
      "client-fingerprint": "chrome",
      "reality-opts": { "public-key": "A".repeat(43), "short-id": "0012" },
    })
  );
  const source = `proxies:
  - {name: four, type: socks4a, server: 127.0.0.1, port: 9}
  - {name: unsupported, type: trojan, server: 127.0.0.1, port: 443, password: fixture, finalmask: {}}
  - {name: real, type: vless, server: 127.0.0.1, port: 443, uuid: 00000000-0000-4000-8000-000000000001, tls: true, client-fingerprint: chrome, reality-opts: {public-key: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA, short-id: 00123456e1234567}}
  - ${variants.join("\n  - ")}
proxy-groups:
  - {name: Main, type: select, proxies: [four, unsupported, real], default-selected: unsupported}
rules:
  - MATCH,Main`;
  const path = join(dir, "config");
  const raw = await normalizeSubscription(
    source,
    async text => {
      await writeFile(path, text);
      const { stdout } = await exec(converter, [path, "--only-nodes", "--out", "-"]);
      return JSON.stringify({ outbounds: JSON.parse(stdout) });
    },
    (names, reasons) => {
      assert.deepEqual(names, ["unsupported", "vision4", "vision5"]);
      assert.equal(reasons.get("unsupported"), "finalmask");
    }
  );
  const outs = JSON.parse(raw).outbounds;
  assert.equal(outs.find((o: any) => o.tag === "real").tls.reality.short_id, "00123456e1234567");
  assert.equal(outs.find((o: any) => o.tag === "four").version, "4a");
  for (let i = 0; i < 4; i++) {
    const vision = outs.find((o: any) => o.tag === "vision" + i);
    assert.equal(vision.transport, undefined);
    assert.equal(vision.flow, "xtls-rprx-vision");
    assert.equal(vision.tls.server_name, "example.test");
    assert.equal(vision.tls.reality.short_id, "0012");
    assert.equal(vision.tls.reality.enabled, true);
  }
  assert.deepEqual(outs.find((o: any) => o.tag === "Main").outbounds, ["four", "real"]);
  await writeFile(path, raw);
  await exec(core, ["check", "-c", path]);
});
