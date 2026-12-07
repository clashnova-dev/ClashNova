import assert from "node:assert/strict";
import test from "node:test";
import { clashRules, clashResolveRule } from "../src/lib/clash-rules.ts";
import { expandClashProviders } from "../src/lib/clash-providers.ts";
import { openRuleEntries, saveRuleEntries } from "../src/lib/route-rules.ts";
import { builtinRouteRules, usesBuiltinRouting } from "../src/lib/routing-rules.ts";
import { ruleGroups } from "../src/lib/rule-viewer.ts";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { request } from "node:http";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdtemp, writeFile, rm, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

test("新增规则在首个兜底动作之前；条件规则和非终止解析保留顺序", () => {
  const added = { id: "new", type: "domain", value: "blocked.test", policy: "reject" as const };
  for (const final of [
    { outbound: "Proxy" },
    { action: "reject", method: "drop" },
    { action: "route", outbound: "Proxy" },
  ]) {
    const rules = [clashResolveRule(), { domain: ["specific.test"], outbound: "Proxy" }, final];
    assert.deepEqual(saveRuleEntries(openRuleEntries(rules), [added]), [
      ...rules.slice(0, 2),
      { domain: ["blocked.test"], action: "reject" },
      final,
    ]);
    assert.deepEqual(saveRuleEntries(openRuleEntries(rules), []), rules);
  }
});
test("外部订阅规则/默认出口优先；无路由订阅和内建配置仍使用客户端分流", () => {
  assert.equal(usesBuiltinRouting(true, { rules: [{ domain: ["bilibili.com"], outbound: "Proxy" }] }), false);
  assert.equal(usesBuiltinRouting(true, { final: "Proxy" }), false);
  assert.equal(usesBuiltinRouting(true, { rules: [] }), true);
  assert.equal(usesBuiltinRouting(false, { final: "select" }), true);
  const groups = ruleGroups([clashResolveRule(), { outbound: "Proxy" }], "select", 0, 0);
  assert.equal(groups[0].source, "subscription");
  assert.equal(groups[0].target, "resolve");
  assert(!JSON.stringify(groups[0]).includes("clashnova-clash-resolve"));
});
test("域名大小写归一化；正则和进程名保留大小写语义", () => {
  const result = clashRules(
    [
      "DOMAIN,EXAMPLE.TEST,Proxy",
      "DOMAIN-SUFFIX,EXAMPLE.TEST,Proxy",
      "DOMAIN-KEYWORD,EXAMPLE,Proxy",
      "DOMAIN-REGEX,Example.*,Proxy",
      "PROCESS-NAME,Example,Proxy",
    ],
    x => x
  );
  assert.deepEqual(
    result.map(rule => Object.values(rule)[0]),
    [["example.test"], ["example.test"], ["example"], ["Example.*"], ["Example"]]
  );
});
test("规则集 src/no-resolve 参数在策略之后，支持集合参数继承且逻辑条件不丢标记", async () => {
  const source = {
    "rule-providers": {
      p: {
        type: "inline",
        behavior: "classical",
        payload: ["IP-CIDR,10.0.0.0/8,src", "IP-CIDR6,fc00::/7,no-resolve,src", "DOMAIN,EXAMPLE.TEST"],
      },
    },
    rules: ["RULE-SET,p,DIRECT,no-resolve"],
  };
  const result = await expandClashProviders(source);
  const rules = clashRules(result.source.rules, x => x);
  assert.deepEqual(rules, [
    { source_ip_cidr: ["10.0.0.0/8"], outbound: "DIRECT" },
    { source_ip_cidr: ["fc00::/7"], outbound: "DIRECT" },
    { domain: ["example.test"], outbound: "DIRECT" },
  ]);
  source.rules = ["RULE-SET,p,DIRECT,src,no-resolve"];
  assert.deepEqual(
    clashRules((await expandClashProviders(source)).source.rules, x => x),
    rules
  );
  source["rule-providers"].p.payload = ["AND,((NETWORK,tcp),(IP-CIDR,10.0.0.0/8))"];
  source.rules = ["RULE-SET,p,DIRECT,no-resolve"];
  assert.equal(clashRules((await expandClashProviders(source)).source.rules, x => x)[0].type, "logical");
  source["rule-providers"].p.payload = ["IP-CIDR,10.0.0.0/8,src,src"];
  await assert.rejects(expandClashProviders(source), /duplicate rule flags/);
});

test("实际内核：新增规则、订阅优先、大小写、DNS 失败继续匹配与成功 IP 分流", { timeout: 30000 }, async t => {
  const triple =
    process.platform === "darwin"
      ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
      : process.platform === "win32"
        ? "x86_64-pc-windows-msvc.exe"
        : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
  const core = process.env.CLASHNOVA_TEST_CORE ?? resolve(`src-tauri/binaries/airport-core-${triple}`);
  try {
    await access(core);
  } catch (error) {
    if (process.env.CLASHNOVA_TEST_CORE) throw error;
    t.skip("先执行 prepare:sidecars");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "clashnova-rule-regressions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function run(name: string, rules: unknown[], host: string, dns?: object) {
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = (listener.address() as import("node:net").AddressInfo).port;
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const config = {
      log: { level: "debug" },
      inbounds: [{ type: "mixed", listen: "127.0.0.1", listen_port: port }],
      outbounds: [
        { type: "block", tag: "direct" },
        { type: "block", tag: "Proxy" },
      ],
      route: { rules },
      ...(dns ? { dns } : {}),
    };
    const path = join(dir, name + ".json");
    await writeFile(path, JSON.stringify(config));
    const child = spawn(core, ["run", "-c", path]);
    let logs = "";
    const closed = once(child, "close").catch(() => []);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("startup timeout " + logs)), 5000);
        child.once("error", error => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", () => {
          clearTimeout(timer);
          reject(Error(logs));
        });
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", data => {
            logs += data;
            if (logs.includes("sing-box started")) {
              clearTimeout(timer);
              resolve();
            }
          });
      });
      await new Promise<void>(resolve => {
        const req = request({ host: "127.0.0.1", port, path: "http://" + host + "/", agent: false }, response => {
          response.resume();
          response.on("end", resolve);
        });
        req.on("error", () => resolve());
        req.setTimeout(3000, () => req.destroy());
        req.end();
      });
    } finally {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    }
    return logs;
  }
  const added = saveRuleEntries(openRuleEntries([{ outbound: "Proxy" }]), [
    { id: "new", type: "domain", value: "blocked.test", policy: "reject" },
  ]);
  assert.match(await run("editor", added, "blocked.test"), /match\[0\].*=> reject/);
  const subscription = clashRules(["DOMAIN,bilibili.com,Proxy", "MATCH,REJECT"], x => x);
  assert.match(
    await run(
      "priority",
      [...builtinRouteRules(usesBuiltinRouting(true, { rules: subscription })), ...subscription],
      "bilibili.com"
    ),
    /match\[0\].*=> route\(Proxy\)/
  );
  assert.match(
    await run(
      "case",
      clashRules(["DOMAIN-SUFFIX,EXAMPLE.TEST,Proxy", "MATCH,REJECT"], x => x),
      "www.example.test"
    ),
    /match\[0\].*=> route\(Proxy\)/
  );
  const socket = createSocket("udp4");
  let queries = 0,
    success = false;
  socket.on("message", (message, peer) => {
    queries++;
    const response = Buffer.from(message);
    response.writeUInt16BE(success ? 0x8180 : 0x8183, 2);
    response.writeUInt16BE(0, 6);
    response.writeUInt16BE(0, 8);
    response.writeUInt16BE(0, 10);
    // The local DNS fixture covers both NXDOMAIN and a successful A record, and reaches neither
    // the system resolver nor the public internet.
    if (success && message.readUInt16BE(message.length - 4) === 1) {
      response.writeUInt16BE(1, 6);
      socket.send(
        Buffer.concat([response, Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 10, 0, 0, 8])]),
        peer.port,
        peer.address
      );
    } else socket.send(response, peer.port, peer.address);
  });
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  const dns = { servers: [{ type: "udp", tag: "fixture", server: "127.0.0.1", server_port: socket.address().port }] };
  const rules = clashRules(["IP-CIDR,10.0.0.0/8,DIRECT", "DOMAIN,proxy-only.test,Proxy", "MATCH,REJECT"], x =>
    x === "DIRECT" ? "direct" : x
  );
  try {
    assert.match(await run("dns-fails", rules, "proxy-only.test", dns), /match\[2\].*=> route\(Proxy\)/);
    assert(queries > 0);
    const native = [{ action: "resolve" }, ...rules.slice(1)];
    assert.doesNotMatch(await run("native-resolve", native, "proxy-only.test", dns), /=> route\(Proxy\)/);
    success = true;
    assert.match(await run("dns-success", rules, "proxy-only.test", dns), /match\[1\].*=> route\(direct\)/);
    queries = 0;
    const noResolve = clashRules(["IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "DOMAIN,proxy-only.test,Proxy"], x =>
      x === "DIRECT" ? "direct" : x
    );
    assert.match(await run("no-resolve", noResolve, "proxy-only.test", dns), /match\[1\].*=> route\(Proxy\)/);
    assert.equal(queries, 0);
  } finally {
    socket.close();
  }
});
