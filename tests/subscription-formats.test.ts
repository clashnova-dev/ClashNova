import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { createServer as createHttpServer, request } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { parseClientSubscription } from "../src/lib/subscription-formats.ts";
const exec = promisify(execFile);
const uuid = "00000000-0000-4000-8000-000000000001";
const uri = "trojan://example-password@127.0.0.1:443?sni=example.test#Node";
const cases = {
  Shadowrocket: uri,
  Clash:
    'proxies:\n  - {name: Node, type: trojan, server: 127.0.0.1, port: 443, password: example-password}\nproxy-groups:\n  - {name: Proxy, type: select, proxies: [Node, DIRECT]}\nrules: ["MATCH,Proxy"]',
  "sing-box": JSON.stringify({
    outbounds: [
      {
        type: "trojan",
        tag: "Node",
        server: "127.0.0.1",
        server_port: 443,
        password: "example-password",
        tls: { enabled: true },
      },
    ],
  }),
  "v2ray/base64": Buffer.from(uri).toString("base64"),
  Stash:
    'proxies:\n  - {name: Node, type: socks5, server: 127.0.0.1, port: 1080}\nproxy-groups:\n  - {name: Proxy, type: url-test, proxies: [Node], tolerance: 0}\nrules: ["MATCH,Proxy"]',
  Surge:
    "[Proxy]\nNode = trojan, 127.0.0.1, 443, password=example-password, sni=example.test\n[Proxy Group]\nProxy = select, Node, DIRECT\n[Rule]\nDOMAIN,example.test,Proxy\nFINAL,DIRECT",
  "Quantumult X":
    "[server_local]\nshadowsocks=127.0.0.1:443,method=aes-128-gcm,password=example-password,tag=Node\n[policy]\nstatic=Proxy,Node,direct\n[filter_local]\nhost-suffix,example.test,Proxy\nip-cidr,10.0.0.0/8,direct,no-resolve\nfinal,Proxy",
  Loon: `[Proxy]\nNode = Vmess, 127.0.0.1, 443, auto, "${uuid}", transport=ws, path=/socket, host=example.test, over-tls=true, tls-name=example.test\n[Proxy Group]\nProxy = select,Node,DIRECT\n[Rule]\nFINAL,Proxy`,
};
const triple =
  process.platform === "darwin"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
    : process.platform === "win32"
      ? "x86_64-pc-windows-msvc.exe"
      : "x86_64-unknown-linux-gnu";
const core = process.env.CLASHNOVA_TEST_CORE ?? resolve(`src-tauri/binaries/airport-core-${triple}`);
const converter = process.env.CLASHNOVA_TEST_CONVERTER ?? resolve(`src-tauri/binaries/sing-box-sub-${triple}`);
async function convert(raw: string) {
  const dir = await mkdtemp(join(tmpdir(), "clashnova-format-"));
  try {
    const input = join(dir, "input.txt"),
      output = join(dir, "output.json");
    await writeFile(input, raw);
    await exec(converter, ["--url", input, "--out", output, "--only-nodes"]);
    return JSON.stringify({ outbounds: JSON.parse(await readFile(output, "utf8")) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("八类订阅使用打包转换器，并由实际 sing-box 内核检查生成配置", async t => {
  try {
    await access(core);
    await access(converter);
  } catch {
    t.skip("先执行 prepare:sidecars");
    return;
  }
  for (const [name, source] of Object.entries(cases))
    await t.test(name, async () => {
      const config = JSON.parse(await normalizeSubscription(source, convert));
      assert(config.outbounds.some((o: any) => o.tag === "Node"));
      if (source.includes("Proxy")) assert(config.route.rules.length > 0);
      // The desktop's running config adds direct itself; the imported file keeps only the
      // outbounds the user supplied.
      if (!config.outbounds.some((o: any) => o.tag === "direct"))
        config.outbounds.push({ type: "direct", tag: "direct" });
      const dir = await mkdtemp(join(tmpdir(), "clashnova-check-"));
      try {
        const path = join(dir, "config.json");
        await writeFile(path, JSON.stringify(config));
        await exec(core, ["check", "-c", path]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
});
test("INI 密码中的逗号、等号、引号及 IPv6 地址不会被错误拆分", () => {
  const parsed = parseClientSubscription('[Proxy]\nNode=shadowsocks,::1,443,aes-128-gcm,"a,b=c\\\"d",udp=true')!;
  assert.equal(parsed.outbounds[0].password, 'a,b=c"d');
  const qx = parseClientSubscription('trojan=[::1]:443,password="a,b=c",over-tls=true,tls-host=example.test,tag=Node')!;
  assert.equal(qx.outbounds[0].server, "::1");
  assert.equal(qx.outbounds[0].password, "a,b=c");
  assert.equal(qx.outbounds[0].tls.server_name, "example.test");
});
test("TLS、WebSocket、规则顺序及 no-resolve 保留，未知功能不得静默丢弃", async () => {
  const loon = JSON.parse(
    await normalizeSubscription(cases.Loon, async () => {
      throw Error("unexpected converter");
    })
  );
  const node = loon.outbounds.find((o: any) => o.tag === "Node");
  assert.deepEqual(node.transport, { type: "ws", path: "/socket", headers: { Host: "example.test" } });
  assert.equal(node.tls.insecure, false);
  const qx = JSON.parse(await normalizeSubscription(cases["Quantumult X"], convert));
  assert.deepEqual(qx.route.rules[1], { ip_cidr: ["10.0.0.0/8"], outbound: "direct" });
  for (const source of [
    cases.Surge + "\n[MITM]\nhostname=example.test",
    cases.Surge.replace("sni=example.test", "unknown-option=true"),
    "[Proxy]\nNode=snell,127.0.0.1,443,psk=secret",
    cases.Loon.replace("transport=ws", "transport=unknown"),
  ]) {
    await assert.rejects(normalizeSubscription(source, convert), /subscriptionRuleUnsupported/);
  }
});

test("常见 INI 协议和混淆参数由实际核心校验，Base64 包装不丢失规则", async t => {
  try {
    await access(core);
  } catch {
    t.skip("先执行 prepare:sidecars");
    return;
  }
  const lines = [
    'ss=ss,127.0.0.1,443,aes-128-gcm,"example-password",obfs=tls,obfs-host=example.test,udp-over-tcp=true',
    `vm=vmess,127.0.0.1,443,username=${uuid},tls=true,ws=true,ws-path=/ws,ws-headers=Host:example.test`,
    `vl=vless,127.0.0.1,443,uuid=${uuid},tls=true`,
    "hy=hysteria2,127.0.0.1,443,password=example-password,download-bandwidth=100",
    `tu=tuic-v5,127.0.0.1,443,uuid=${uuid},password=example-password,alpn=h3`,
    "any=anytls,127.0.0.1,443,password=example-password",
    "http=https,127.0.0.1,443,username=test,password=example-password",
    "socks=socks5,127.0.0.1,1080,username=test,password=example-password,udp=false",
    "socksTLS=socks5-tls,127.0.0.1,443,username=test,password=fixture,sni=example.test,udp-over-tcp=true",
    `reality=vless,127.0.0.1,443,uuid=${uuid},tls=true,public-key=${"A".repeat(43)},short-id=abcd,client-fingerprint=chrome`,
    "obfsHy=hysteria2,127.0.0.1,443,password=fixture,obfs=salamander,obfs-password=fixture",
    `httpVM=vmess,127.0.0.1,443,username=${uuid},obfs=http,obfs-host=example.test`,
    `pinned=https,127.0.0.1,443,tls-pubkey-sha256=${"ab".repeat(32)},tls-alpn=026832`,
  ];
  const config = await normalizeSubscription(
    "[Proxy]\n" +
      lines.join("\n") +
      "\n[Rule]\nIN-USER,user1/user2,DIRECT\nIN-NAME,mixed,DIRECT\nSRC-IP-CIDR6,fc00::/7,DIRECT\nFINAL,socksTLS",
    convert
  );
  const dir = await mkdtemp(join(tmpdir(), "clashnova-protocols-"));
  try {
    const path = join(dir, "config.json");
    await writeFile(path, config);
    await exec(core, ["check", "-c", path]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const plain = await normalizeSubscription(cases.Surge, convert);
  assert.equal(await normalizeSubscription(Buffer.from(cases.Surge).toString("base64"), convert), plain);
});

// Verifies the real proxy path through a local SS server of its own: no TUN is started, and
// neither the system proxy nor the user's subscriptions are touched.
test("八类订阅实际启动内核，传输经代理到达目标且拒绝规则生效", { timeout: 30000 }, async t => {
  try {
    await access(core);
    await access(converter);
  } catch {
    t.skip("先执行 prepare:sidecars");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "clashnova-runtime-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function freePort(): Promise<number> {
    const server = createTcpServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as import("node:net").AddressInfo).port;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
  }
  async function startCore(name: string, config: object) {
    const path = join(dir, `${name}.json`);
    await writeFile(path, JSON.stringify(config));
    const child = spawn(core, ["run", "-c", path], { stdio: ["ignore", "pipe", "pipe"] });
    let logs = "";
    const exited = once(child, "close").catch(() => []);
    async function stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }
    t.after(stop);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`内核启动超时: ${logs}`)), 5000);
      function done(error?: Error) {
        clearTimeout(timer);
        error ? reject(error) : resolve();
      }
      child.on("error", done);
      child.on("exit", code => done(Error(`内核提前退出 ${code}: ${logs}`)));
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", chunk => {
          logs += chunk.toString();
          if (logs.includes("sing-box started")) done();
        });
    });
    return { stop, logs: () => logs };
  }
  const origin = createHttpServer((req, res) => {
    res.writeHead(200);
    res.end(`received:${req.url}`);
  });
  origin.listen(0, "127.0.0.1");
  await once(origin, "listening");
  t.after(() => new Promise<void>(resolve => origin.close(() => resolve())));
  const originPort = (origin.address() as import("node:net").AddressInfo).port;
  const upstreamPort = await freePort();
  const upstream = await startCore("upstream", {
    log: { level: "info" },
    inbounds: [
      {
        type: "shadowsocks",
        tag: "fixture-upstream",
        listen: "127.0.0.1",
        listen_port: upstreamPort,
        method: "aes-128-gcm",
        password: "fixture-password",
        network: "tcp",
      },
    ],
    outbounds: [{ type: "direct", tag: "origin" }],
  });
  const ssUri = `ss://${Buffer.from("aes-128-gcm:fixture-password").toString("base64")}@127.0.0.1:${upstreamPort}#Node`;
  const clash = JSON.stringify({
    proxies: [
      {
        name: "Node",
        type: "ss",
        server: "127.0.0.1",
        port: upstreamPort,
        cipher: "aes-128-gcm",
        password: "fixture-password",
      },
    ],
    "proxy-groups": [{ name: "Proxy", type: "select", proxies: ["Node"] }],
    rules: ["DOMAIN,blocked.invalid,REJECT", "MATCH,Proxy"],
  });
  const ini = `[Proxy]\nNode=ss,127.0.0.1,${upstreamPort},aes-128-gcm,fixture-password\n[Proxy Group]\nProxy=select,Node\n[Rule]\nDOMAIN,blocked.invalid,REJECT\nFINAL,Proxy`;
  const fixtures = {
    Shadowrocket: ssUri,
    Clash: clash,
    "sing-box": JSON.stringify({
      outbounds: [
        {
          type: "shadowsocks",
          tag: "Node",
          server: "127.0.0.1",
          server_port: upstreamPort,
          method: "aes-128-gcm",
          password: "fixture-password",
        },
      ],
      route: { rules: [{ domain: ["blocked.invalid"], action: "reject" }], final: "Node" },
    }),
    "v2ray-base64": Buffer.from(ssUri).toString("base64"),
    Stash: clash,
    Surge: ini,
    Loon: ini,
    QuantumultX: `[server_local]\nshadowsocks=127.0.0.1:${upstreamPort},method=aes-128-gcm,password=fixture-password,tag=Node\n[policy]\nstatic=Proxy,Node\n[filter_local]\nhost,blocked.invalid,reject\nfinal,Proxy`,
  };
  function fetchThrough(port: number, url: string): Promise<{ status: number | undefined; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path: url, method: "GET", agent: false }, res => {
        let body = "";
        res.on("data", chunk => {
          body += chunk;
        });
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject);
      req.setTimeout(3000, () => req.destroy(Error("请求超时")));
      req.end();
    });
  }
  for (const [name, source] of Object.entries(fixtures))
    await t.test(name, async () => {
      const config = JSON.parse(await normalizeSubscription(source, convert));
      const clientPort = await freePort();
      config.log = { level: "debug" };
      config.inbounds = [{ type: "mixed", tag: "fixture-client", listen: "127.0.0.1", listen_port: clientPort }];
      const before = upstream.logs().length;
      const client = await startCore(name, config);
      try {
        const result = await fetchThrough(clientPort, `http://127.0.0.1:${originPort}/${name}`);
        assert.equal(result.status, 200);
        assert.equal(result.body, `received:/${name}`);
        assert.match(client.logs(), /outbound\/shadowsocks\[Node\]/);
        assert.match(upstream.logs().slice(before), /inbound\/shadowsocks\[fixture-upstream\]/);
        if (source.includes("blocked.invalid")) {
          const blocked = await fetchThrough(clientPort, "http://blocked.invalid/denied").catch(() => null);
          assert.notEqual(blocked?.status, 200);
          await client.stop();
          assert.match(client.logs(), /reject/);
        }
      } finally {
        await client.stop();
      }
    });
  await upstream.stop();
});
