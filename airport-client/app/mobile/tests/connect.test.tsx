// Connecting and what a running tunnel reports, with the host's VPN calls faked and its events sent
// as the host would. Build the core first: see README.md.
import { expect, open, test } from "nsh/test";

const address = "https://sub.example.com/clash.yaml";

const clash = `
proxies:
  - {name: "HK 01", type: ss, server: hk1.example.com, port: 8388, cipher: aes-128-gcm, password: p}
  - {name: "JP 01", type: trojan, server: jp1.example.com, port: 443, password: p}
  - {name: "US 01", type: hysteria2, server: us1.example.com, port: 443, password: p}
  - {name: "SG 01", type: ss, server: sg1.example.com, port: 8388, cipher: aes-128-gcm, password: p}
proxy-groups:
  - {name: Proxy, type: select, proxies: ["HK 01", "JP 01", "US 01", "SG 01"]}
rules:
  - MATCH,Proxy
`;

const delays: Record<string, number> = { "HK 01": 210, "JP 01": 60, "US 01": 130, "SG 01": -1 };

interface Options {
  /** What `vpn.start` fails with. */
  refuse?: string;
  /** A node the core cannot run. */
  bad?: string;
}

const state = (status: string, error: string | null = null) => ({ status, startedAt: null, error });

async function launch(options: Options = {}) {
  const kept: Record<string, string> = {};
  const calls: [string, any][] = [];
  const record =
    (name: string, answer: (data: any) => unknown = () => null) =>
    (data: unknown) => {
      calls.push([name, data]);
      return answer(data);
    };
  let app: any;
  app = await open("../../Mobile.tsx", {
    host: {
      handlers: {
        "app.secureRead": (data: unknown) => kept[(data as { key: string }).key] ?? null,
        "app.secureWrite": (data: unknown) => {
          const { key, value } = data as { key: string; value: string };
          kept[key] = value;
        },
        "app.ruleRoot": () => "/rules",
        "app.ruleNames": () => [],
        "vpn.observe": () => state("disconnected"),
        "vpn.checkConfig": (data: unknown) =>
          options.bad && (data as { config: string }).config.includes(options.bad) ? "invalid node" : null,
        "vpn.setServiceOptions": record("options"),
        "vpn.start": record("start", () => {
          if (options.refuse) throw new Error(options.refuse);
          app.host.send("vpn.state", state("connecting"));
          return null;
        }),
        // The system reports the stop by itself.
        "vpn.stop": record("stop", () => {
          app.host.send("vpn.state", state("disconnecting"));
          app.host.send("vpn.state", state("disconnected"));
          return null;
        }),
        "vpn.selectOutbound": record("select"),
        "vpn.measureNodeDelay": record("measure", data => delays[data.tag] ?? -2),
        "vpn.setClashMode": record("mode"),
        "vpn.closeConnection": record("close"),
      },
    },
    network: { [`GET ${address}`]: { body: clash } } as never,
    locale: "zh-CN",
  });
  await app.press("text:/^订阅$/");
  await app.press("role:button[添加订阅]");
  await app.waitFor("订阅链接");
  await app.type("label:订阅链接", address);
  await app.press("role:button[添加]");
  await app.waitFor(options.bad ? "3 个节点 · 更新于 刚刚" : "4 个节点 · 更新于 刚刚");
  await app.back();
  const of = (name: string) => calls.filter(([called]) => called === name).map(([, data]) => data);
  const send = (event: string, data: unknown) => app.host.send(event, data);
  const connect = async () => {
    const before = of("start").length;
    await app.press("role:button[连接]");
    await app.waitUntil(() => of("start").length === before + 1);
    await send("vpn.state", state("connected"));
    await app.waitFor("已连接");
  };
  return { app, of, send, connect };
}

test("connecting runs a config for the stored subscription and follows the tunnel", async () => {
  const { app, of, send, connect } = await launch();
  // The stored recovery preference is applied once the core answers.
  expect(of("options")[0]).toEqual({
    onDemand: true,
    includeAllNetworks: false,
    excludeLocalNetworks: true,
    excludeAPNs: true,
  });
  await connect();
  const config = JSON.parse(of("start")[0].config);
  const tun = config.inbounds.find((inbound: any) => inbound.type === "tun");
  expect(tun.mtu).toBe(1500);
  const tags = config.outbounds.map((outbound: any) => outbound.tag);
  for (const node of ["HK 01", "JP 01", "US 01", "SG 01"]) expect(tags).toContain(node);

  await send("vpn.stats", { uplink: 2048, downlink: 3 * 1024 * 1024 });
  await app.waitFor("3.0 MB/s");
  await app.waitFor("2.0 KB/s");

  const connection = (id: string, domain: string, closedAt: number) => ({
    id,
    network: "tcp",
    destination: "203.0.113.7:443",
    domain,
    outbound: "JP 01",
    rule: "final",
    uplink: 10,
    downlink: 20,
    uplinkTotal: 512,
    downlinkTotal: 512,
    closedAt,
  });
  await send("vpn.connections", [
    connection("a", "one.example.com", 0),
    connection("b", "two.example.com", 0),
    connection("c", "gone.example.com", 1_700_000_000_000),
  ]);
  await app.waitFor("活跃连接 2");
  await app.press("text:活跃连接 2");
  await app.waitFor("one.example.com");
  expect(app.texts()).not.toContain("gone.example.com");
  await app.press("role:button[关闭连接] >> nth=1");
  await app.waitUntil(() => of("close").length === 1);
  expect(of("close")[0]).toEqual({ id: "b" });
  await app.back();

  await app.press("text:/^日志$/");
  const line = "\x1b[32msing-box started\x1b[0m";
  await send("vpn.logs", { type: "logs", reset: false, entries: [{ level: 4, message: line }] });
  await app.waitFor("sing-box started");
  await app.back();

  await app.press("role:button[断开连接]");
  await app.waitFor("未连接");
  await app.waitFor("已断开");
  expect(of("stop").length).toBe(1);
});

test("a start the system refuses says why", async () => {
  const { app, of } = await launch({ refuse: "The VPN permission was not granted." });
  await app.press("role:button[连接]");
  await app.waitFor("连接失败：The VPN permission was not granted.");
  await app.waitFor("连接失败");
  expect(of("start").length).toBe(1);
});

test("a tunnel that stops says why, whether it was up or still starting", async () => {
  const { app, send, connect } = await launch();
  await connect();
  await send("vpn.state", state("disconnected", "lost the server"));
  await app.waitFor("系统 VPN 已停止：lost the server");

  // A silent stop while starting is given two seconds to turn into something else.
  await app.press("role:button[连接]");
  await app.waitFor("连接中");
  await send("vpn.state", state("disconnected"));
  await app.waitFor("连接失败：The tunnel stopped before it connected.");
});

test("while connected a node switches in place and a network setting reconnects", async () => {
  const { app, of, send, connect } = await launch();
  await connect();
  await app.press("text:当前 · 按延迟自动挑选");
  await app.press("text:JP 01");
  await app.waitUntil(() => of("select").length > 0);
  expect(of("select").at(-1).outboundTag).toBe("JP 01");
  expect(of("start").length).toBe(1);
  await app.back();

  await app.press("role:button[设置]");
  await app.press("text:/^网络$/");
  await app.press("role:switch[绕过局域网]");
  await app.waitUntil(() => of("start").length === 2);
  expect(of("stop").length).toBe(1);
  await send("vpn.state", state("connected"));
  await app.back();
  await app.back();
  await app.waitFor("已连接");
  await app.waitFor("当前节点 · trojan");
});

test("while connected the latency test and the routing mode go through the tunnel", async () => {
  const { app, of, send, connect } = await launch();
  await connect();
  await send("vpn.clashMode", { modes: ["Rule", "Global"], current: "Rule" });
  await app.press("role:button[全局]");
  await app.waitUntil(() => of("mode").length === 1);
  expect(of("mode")[0]).toEqual({ mode: "Global" });

  await app.press("text:当前 · 按延迟自动挑选");
  await app.press("role:button[测速]");
  await app.waitFor("60 ms");
  await app.waitFor("超时");
  expect(of("measure").map(data => data.tag).sort()).toEqual(["HK 01", "JP 01", "SG 01", "US 01"]);
});

test("a node the core cannot run is left out and named in the log", async () => {
  const { app } = await launch({ bad: "SG 01" });
  await app.press("text:/^日志$/");
  await app.waitFor('Skipped proxy "SG 01": libbox validation failed');
});
