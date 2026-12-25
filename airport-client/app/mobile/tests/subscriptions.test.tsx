// The subscriptions page end to end, with the compiled core running inside NSH, the Keychain
// handlers faked and the downloads stubbed. Build the core first: see README.md.
import { expect, open, test } from "nsh/test";

const storeKey = "airport.subscription-state.v1";
const address = "https://sub.example.com/clash.yaml";

const clash = `
proxies:
  - {name: "HK 01", type: ss, server: hk1.example.com, port: 8388, cipher: aes-128-gcm, password: p}
  - {name: "JP 01", type: trojan, server: jp1.example.com, port: 443, password: p}
proxy-providers:
  extra: {type: http, url: "https://sub.example.com/extra.yaml"}
proxy-groups:
  - {name: Proxy, type: select, proxies: ["HK 01", "JP 01", DIRECT], use: [extra]}
  - {name: Auto, type: url-test, include-all: true, url: "http://example.com", interval: 300}
rules:
  - DOMAIN-SUFFIX,example.org,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,Proxy
`;
const extra = `
proxies:
  - {name: "US 01", type: hysteria2, server: us1.example.com, port: 443, password: p}
`;

async function launch(
  network: Record<string, unknown> = {
    [`GET ${address}`]: { body: clash },
    "GET https://sub.example.com/extra.yaml": { body: extra },
  },
  initial: Record<string, string> = {},
) {
  const kept: Record<string, string> = { ...initial };
  const app = await open("../../Mobile.tsx", {
    host: {
      handlers: {
        "app.secureRead": (data: unknown) => kept[(data as { key: string }).key] ?? null,
        "app.secureWrite": (data: unknown) => {
          const { key, value } = data as { key: string; value: string };
          kept[key] = value;
        },
      },
    },
    network: network as never,
    locale: "zh-CN",
  });
  const record = () => JSON.parse(kept[storeKey] ?? "null");
  const subs = () => (record()?.externalSubs ?? []).map((entry: string) => JSON.parse(entry));
  // A parsed subscription keeps its config, not a separate node list, as the Flutter app does.
  const tags = () =>
    (subs()[0]?.profile?.outbounds ?? [])
      .map((outbound: { tag: string }) => outbound.tag)
      .filter((tag: string) => /^(HK|JP|US) /.test(tag));
  return { app, kept, record, subs, tags };
}

async function openSubscriptions(app: Awaited<ReturnType<typeof launch>>["app"]) {
  await app.press("text:/^订阅$/");
  await app.waitFor("添加订阅");
}

async function add(app: Awaited<ReturnType<typeof launch>>["app"], url: string, name = "") {
  await app.press("role:button[添加订阅]");
  await app.waitFor("订阅链接");
  if (name) await app.type("label:名称（可选）", name);
  await app.type("label:订阅链接", url);
  await app.press("role:button[添加]");
}

test("adding a subscription downloads it, its providers and keeps it", async () => {
  const { app, record, subs, tags } = await launch();
  await openSubscriptions(app);
  await app.waitFor("还没有订阅");
  await add(app, address, "Work");
  await app.waitFor("3 个节点 · 更新于 刚刚");
  expect(subs()[0].name).toBe("Work");
  expect(tags()).toEqual(["HK 01", "JP 01", "US 01"]);
  expect(record().activeSubKey).toBe(`ext:${address}`);
});

test("a stored subscription is shown, refreshed, copied and deleted", async () => {
  const first = await launch();
  await openSubscriptions(first.app);
  await add(first.app, address);
  await first.app.waitUntil(() => first.tags().length === 3);
  const stored = first.kept[storeKey]!;
  first.app.dispose();

  const second = await launch(undefined, { [storeKey]: stored });
  await openSubscriptions(second.app);
  await second.app.waitFor("3 个节点 · 更新于 刚刚");
  await second.app.press("role:button[复制]");
  expect(second.app.clipboard()).toBe(address);
  await second.app.press("role:button[刷新节点]");
  await second.app.waitUntil(() => second.app.requests().length === 2);
  await second.app.press("role:button[删除]");
  await second.app.waitFor("还没有订阅");
  await second.app.waitUntil(() => second.subs().length === 0);
});

test("a failed download says why and keeps the subscription", async () => {
  const { app, subs } = await launch({ [`GET ${address}`]: { status: 500, body: "no" } });
  await openSubscriptions(app);
  await add(app, address);
  await app.waitFor("text:/500/ >> nth=0");
  expect(subs()).toHaveLength(1);
  expect(subs()[0].profile).toBe(undefined);
  expect(subs()[0].outbounds).toHaveLength(0);
});

test("a plain http address is refused outside development", async () => {
  const { app, subs } = await launch();
  await openSubscriptions(app);
  await add(app, "http://sub.example.com/clash.yaml");
  // The message goes to the home page's status line, as in the Flutter app.
  await app.back();
  await app.waitFor("text:/https/i >> nth=0");
  expect(app.requests()).toEqual([]);
  expect(subs()).toHaveLength(0);
});
