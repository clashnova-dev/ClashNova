/** 用实际内核和本机 HTTP 代理验证调度；不访问公网、不修改系统代理。 */
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";

assert.ok(process.env.CLASHNOVA_CORE_PATH, "Set CLASHNOVA_CORE_PATH");
const core = resolve(process.env.CLASHNOVA_CORE_PATH);
const converter = resolve(
  process.env.CLASHNOVA_CONVERTER_PATH ??
    join(core, "../" + (process.platform === "win32" ? "sing-box-sub.exe" : "sing-box-sub"))
);
const dir = await mkdtemp(join(tmpdir(), "clashnova-groups-"));
const servers: ReturnType<typeof createServer>[] = [];
const sockets = new Set<Socket>();
async function listen(server: ReturnType<typeof createServer>) {
  servers.push(server);
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}
async function node(tag: string) {
  const origin = await listen(createServer((_req, res) => res.end(tag)));
  let available = true;
  const proxy = createServer();
  proxy.on("connect", (_req, client, head) => {
    if (!available) {
      client.destroy();
      return;
    }
    const remote = connect(origin, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      if (head.length) remote.write(head);
      client.pipe(remote).pipe(client);
    });
    remote.on("error", () => client.destroy());
    client.on("error", () => remote.destroy());
    client.on("close", () => remote.destroy());
    remote.on("close", () => client.destroy());
  });
  return {
    port: await listen(proxy),
    setAvailable: (value: boolean) => {
      available = value;
    },
  };
}
async function get(port: number, host = "example.test"): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: "127.0.0.1", port, path: `http://${host}/test`, headers: { Host: host, Connection: "close" } },
      res => {
        let body = "";
        res.on("data", chunk => (body += chunk));
        res.on("end", () => (res.statusCode === 200 ? resolve(body) : reject(Error(`HTTP ${res.statusCode}`))));
      }
    );
    req.on("error", reject);
    req.setTimeout(2000, () => req.destroy(Error("timeout")));
    req.end();
  });
}
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(done => server.close(() => done()));
  return port;
}
let child: ReturnType<typeof spawn> | undefined;
try {
  const a = await node("A"),
    b = await node("B");
  const providerPort = await listen(
    createServer((_req, res) =>
      res.end(
        JSON.stringify({
          proxies: [
            { name: "a", type: "http", server: "127.0.0.1", port: a.port },
            { name: "b", type: "http", server: "127.0.0.1", port: b.port },
          ],
        })
      )
    )
  );
  for (const [kind, strategy] of [
    ["fallback", undefined],
    ["load-balance", "round-robin"],
    ["load-balance", "consistent-hashing"],
    ["load-balance", "sticky-sessions"],
  ] as const) {
    const source = JSON.stringify({
      "proxy-providers": { remote: { type: "http", url: `http://127.0.0.1:${providerPort}/nodes` } },
      "proxy-groups": [
        {
          name: "compat",
          type: kind,
          use: ["remote"],
          strategy,
          url: "http://health.test/204",
          interval: 1,
          timeout: 300,
          lazy: false,
        },
      ],
      rules: ["MATCH,compat"],
    });
    const config = JSON.parse(
      await normalizeSubscription(
        source,
        async raw => {
          const input = join(dir, "source.json");
          await writeFile(input, raw);
          const outbounds = JSON.parse(
            execFileSync(converter, [input, "--only-nodes", "--out", "-"], { encoding: "utf8" })
          );
          return JSON.stringify({ outbounds });
        },
        undefined,
        async ({ url, headers }) => {
          const res = await fetch(url, { headers });
          assert.equal(res.status, 200);
          return res.text();
        }
      )
    );
    const port = await freePort();
    config.log = { disabled: true };
    config.inbounds = [{ type: "mixed", listen: "127.0.0.1", listen_port: port }];
    config.route.final = "compat";
    const path = join(dir, "runtime.json");
    await writeFile(path, JSON.stringify(config));
    execFileSync(core, ["check", "-c", path]);
    child = spawn(core, ["run", "-c", path], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr!.on("data", chunk => (errors += chunk));
    const closed = once(child, "exit");
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await get(port);
          break;
        } catch (error) {
          if (attempt > 100 || child.exitCode !== null) throw Error(`${error}; ${errors}`);
          await delay(20);
        }
      }
      if (kind === "fallback") {
        assert.equal(await get(port), "A");
        a.setAvailable(false);
        await delay(1200);
        assert.equal(await get(port), "B");
        a.setAvailable(true);
        await delay(1200);
        assert.equal(await get(port), "A");
      } else if (strategy === "round-robin") {
        const results = [];
        for (let i = 0; i < 6; i++) results.push(await get(port));
        assert.deepEqual([...new Set(results)].sort(), ["A", "B"]);
        for (let i = 1; i < results.length; i++) assert.notEqual(results[i], results[i - 1]);
      } else {
        const selected = await get(port, "www.example.com");
        for (let i = 0; i < 4; i++) assert.equal(await get(port, "api.example.com"), selected);
      }
      console.log(
        JSON.stringify({
          strategy: strategy ?? kind,
          result: "passed",
          provider: "real HTTP",
          converter: "bundled",
          core: "bundled",
        })
      );
    } finally {
      child.kill("SIGTERM");
      await closed;
      child = undefined;
    }
  }
} finally {
  child?.kill("SIGTERM");
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(server => new Promise<void>(done => server.close(() => done()))));
  await rm(dir, { recursive: true, force: true });
}
