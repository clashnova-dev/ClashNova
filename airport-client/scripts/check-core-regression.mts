/** 隔离回归：只监听 loopback，不改系统代理、不读取用户订阅。 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer, request } from "node:http";
import { createServer as tcpServer } from "node:net";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";

const binary = process.env.CLASHNOVA_CORE_PATH;
assert.ok(binary, "Set CLASHNOVA_CORE_PATH to the built airport-core binary");
const core = resolve(binary);
const dir = await mkdtemp(`${tmpdir()}/clashnova-core-qa-`);
async function freePort() {
  const server = tcpServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(done => server.close(() => done()));
  return port;
}
const download = 1024 * 1024,
  upload = 512 * 1024;
const origin = createServer(async (req, res) => {
  if (req.method === "POST") {
    let bytes = 0;
    for await (const chunk of req) bytes += chunk.length;
    res.writeHead(200, { "Content-Length": "0", "cf-meta-upload-bytes": String(bytes) }).end();
  } else {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(download) });
    res.end(req.method === "HEAD" ? undefined : Buffer.alloc(download));
  }
}).listen(0, "127.0.0.1");
await once(origin, "listening");
const originPort = (origin.address() as { port: number }).port;
async function throughProxy(port: number, method: string, bytes = 0) {
  return new Promise<{ bytes: number; ack: string | undefined }>((done, fail) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: `http://127.0.0.1:${originPort}/test`,
        headers: {
          Host: `127.0.0.1:${originPort}`,
          Connection: "close",
          ...(bytes ? { "Content-Length": String(bytes) } : {}),
        },
      },
      res => {
        let received = 0;
        res.on("data", chunk => {
          received += chunk.length;
        });
        res.on("error", fail);
        res.on("end", () =>
          res.statusCode === 200
            ? done({ bytes: received, ack: res.headers["cf-meta-upload-bytes"] as string })
            : fail(Error(`HTTP ${res.statusCode}`))
        );
      }
    );
    req.setTimeout(2000, () => req.destroy(Error("proxy request timeout")));
    req.on("error", fail);
    req.end(bytes ? Buffer.alloc(bytes) : undefined);
  });
}
try {
  // 用内核验证新增的规则、保留名称映射与长周期 URL-test，避免只验证 JSON 形状。
  const converted = await normalizeSubscription(
    JSON.stringify({
      proxies: [{ name: "node" }],
      "proxy-groups": [
        { name: "select", type: "select", proxies: ["auto", "node"], "default-selected": "node" },
        { name: "auto", type: "url-test", proxies: ["node"], interval: 3600, tolerance: 80 },
      ],
      rules: [
        "DOMAIN-WILDCARD,*.example.test,REJECT-DROP",
        "PROCESS-PATH-WILDCARD,/usr/*/client?,DIRECT",
        "PROCESS-PATH-REGEX,/usr/bin/client[0-9]{1,3},DIRECT",
        "UID,1001,DIRECT",
        "DST-PORT,80/443/8000-9000,DIRECT",
        "SRC-PORT,1024-65535,DIRECT",
        "GEOIP,PRIVATE,REJECT-DROP,src",
        "IP-CIDR,10.0.0.0/8,DIRECT,src,no-resolve",
        "MATCH,select",
      ],
    }),
    async () =>
      JSON.stringify({ outbounds: [{ type: "socks", tag: "node", server: "127.0.0.1", server_port: originPort }] })
  );
  const validation = `${dir}/compat.json`;
  await writeFile(validation, converted, { mode: 0o600 });
  execFileSync(core, ["check", "-c", validation], { stdio: "pipe" });
  const timings: number[] = [];
  for (let run = 0; run < 3; run++) {
    const proxyPort = await freePort(),
      apiPort = await freePort(),
      secret = randomUUID();
    const config = `${dir}/runtime-${run}.json`;
    await writeFile(
      config,
      JSON.stringify({
        log: { disabled: true },
        inbounds: [{ type: "mixed", listen: "127.0.0.1", listen_port: proxyPort }],
        outbounds: [{ type: "direct", tag: "direct" }],
        route: { final: "direct" },
        experimental: { clash_api: { external_controller: `127.0.0.1:${apiPort}`, secret } },
      }),
      { mode: 0o600 }
    );
    const started = performance.now();
    const child = spawn(core, ["run", "-c", config], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", data => {
      stderr += data;
    });
    const stopped = once(child, "exit");
    try {
      for (;;) {
        try {
          await throughProxy(proxyPort, "HEAD");
          break;
        } catch (error) {
          if (child.exitCode !== null || performance.now() - started > 10000) throw Error(`${error}; ${stderr}`);
          await delay(20);
        }
      }
      timings.push(Math.round(performance.now() - started));
      if (run !== 0) continue;
      const headers = { Authorization: `Bearer ${secret}` };
      const before = await fetch(`http://127.0.0.1:${apiPort}/connections`, { headers }).then(r => r.json());
      const abort = new AbortController();
      const response = await fetch(`http://127.0.0.1:${apiPort}/traffic`, { headers, signal: abort.signal });
      assert.equal(response.status, 200);
      let pending = "";
      const samples: { up: number; down: number }[] = [];
      const reading = (async () => {
        try {
          for await (const chunk of response.body!) {
            pending += Buffer.from(chunk).toString();
            let end: number;
            while ((end = pending.indexOf("\n")) >= 0) {
              samples.push(JSON.parse(pending.slice(0, end)));
              pending = pending.slice(end + 1);
            }
          }
        } catch (error) {
          if (!abort.signal.aborted) throw error;
        }
      })();
      try {
        assert.equal((await throughProxy(proxyPort, "GET")).bytes, download);
        assert.equal((await throughProxy(proxyPort, "POST", upload)).ack, String(upload));
        await delay(2200);
        const after = await fetch(`http://127.0.0.1:${apiPort}/connections`, { headers }).then(r => r.json());
        const down = after.downloadTotal - before.downloadTotal,
          up = after.uploadTotal - before.uploadTotal;
        assert.ok(down >= download && down < download + 8192, `download total ${down}`);
        assert.ok(up >= upload && up < upload + 8192, `upload total ${up}`);
        assert.ok(
          samples.some(s => s.down > 0) && samples.some(s => s.up > 0),
          "both /traffic directions must be reported"
        );
        console.log(JSON.stringify({ downloadBytes: down, uploadBytes: up, trafficFrames: samples.length }));
      } finally {
        abort.abort();
        await reading;
      }
    } finally {
      child.kill("SIGTERM");
      await stopped;
    }
  }
  console.log(
    JSON.stringify({
      compatibility: "passed",
      proxyReadyMs: timings,
      scope: "isolated loopback; no system proxy changes",
    })
  );
} finally {
  await new Promise<void>(done => origin.close(() => done()));
  await rm(dir, { recursive: true, force: true });
}
