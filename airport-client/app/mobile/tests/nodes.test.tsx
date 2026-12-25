// The node list: selecting, searching, sorting and the latency test, with the host's TCP probe
// faked. Build the core first: see README.md.
import { expect, open, test } from "nsh/test";

const storeKey = "airport.subscription-state.v1";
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

// What each node's handshake answers: -1 timed out, -2 failed.
const delays: Record<string, number> = { "hk1.example.com": 250, "jp1.example.com": 40, "sg1.example.com": -1 };

async function launch() {
  const kept: Record<string, string> = {};
  const probed: string[] = [];
  const app = await open("../../Mobile.tsx", {
    host: {
      handlers: {
        "app.secureRead": (data: unknown) => kept[(data as { key: string }).key] ?? null,
        "app.secureWrite": (data: unknown) => {
          const { key, value } = data as { key: string; value: string };
          kept[key] = value;
        },
        "app.tcpPing": (data: unknown) => {
          const { host, port } = data as { host: string; port: number };
          probed.push(`${host}:${port}`);
          return delays[host] ?? -2;
        },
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
  await app.waitFor("4 个节点 · 更新于 刚刚");
  await app.back();
  await app.press("text:/^自动选择/ >> nth=0");
  await app.waitFor("全部 4 个节点");
  const record = () => JSON.parse(kept[storeKey] ?? "null");
  // The node names in the order the list shows them.
  const names = () => app.texts().filter(text => /^(HK|JP|US|SG) 01$/.test(text));
  return { app, probed, record, names };
}

test("a chosen node is kept, and searching narrows the list", async () => {
  const { app, record, names } = await launch();
  await app.press("text:JP 01");
  await app.waitUntil(() => record().selectedNodeId === "JP 01");
  await app.type("label:搜索名称 / 地区 / 协议", "hysteria");
  await app.waitUntil(() => names().join() === "US 01");
  await app.type("label:搜索名称 / 地区 / 协议", "nothing like this");
  await app.waitFor("没有匹配的节点");
});

test("the latency test probes TCP nodes only, grades them and sorts by delay", async () => {
  const { app, probed, names } = await launch();
  await app.press("role:button[TCP · 测速]");
  // The UDP node keeps no result; the others show theirs.
  await app.waitFor("40 ms");
  await app.waitFor("250 ms");
  await app.waitFor("超时");
  expect(probed.sort()).toEqual(["hk1.example.com:8388", "jp1.example.com:443", "sg1.example.com:8388"]);
  await app.press("role:button[默认顺序]");
  await app.press("role:button[最低延迟]");
  // Untested and failed nodes sink to the bottom.
  await app.waitUntil(() => names().join() === "JP 01,HK 01,US 01,SG 01");
});

test("a node's TLS settings are saved, checked and can be reset", async () => {
  const { app, record } = await launch();
  const overrides = () => JSON.parse(record().externalSubs[0]).tlsOverrides;
  const choose = async (select: number, option: string) => {
    await app.press(`role:button[跟随订阅] >> nth=${select}`);
    await app.press(`role:button[${option}]`);
  };
  // Only the trojan node runs TLS, so the dialog opens on it.
  await app.press("role:button[节点 TLS 设置]");
  await app.waitFor("下次连接生效");
  await choose(0, "chrome");
  await app.press("role:button[保存]");
  await app.waitUntil(() => overrides()?.["JP 01"]?.fingerprint === "chrome");

  await app.press("role:button[节点 TLS 设置]");
  // Fragment, lowest and highest version are left to follow the subscription.
  await choose(1, "1.3");
  await choose(1, "1.2");
  await app.press("role:button[保存]");
  await app.waitFor("不支持此配置：TLS min > max");
  expect(overrides()["JP 01"]).toEqual({ fingerprint: "chrome" });

  await app.press("text:恢复订阅设置");
  await app.waitUntil(() => overrides() === undefined);
});
