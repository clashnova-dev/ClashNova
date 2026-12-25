// The proxy chain page: adding, dragging into order, removing, applying and turning it off.
import { expect, open, test } from "nsh/test";

const storeKey = "airport.subscription-state.v1";
const address = "https://sub.example.com/clash.yaml";

const clash = `
proxies:
  - {name: "HK 01", type: ss, server: hk1.example.com, port: 8388, cipher: aes-128-gcm, password: p}
  - {name: "JP 01", type: trojan, server: jp1.example.com, port: 443, password: p}
  - {name: "US 01", type: hysteria2, server: us1.example.com, port: 443, password: p}
proxy-groups:
  - {name: Proxy, type: select, proxies: ["HK 01", "JP 01", "US 01"]}
rules:
  - MATCH,Proxy
`;

async function launch() {
  const kept: Record<string, string> = {};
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
    network: { [`GET ${address}`]: { body: clash } } as never,
    locale: "zh-CN",
  });
  await app.press("text:/^订阅$/");
  await app.press("role:button[添加订阅]");
  await app.waitFor("订阅链接");
  await app.type("label:订阅链接", address);
  await app.press("role:button[添加]");
  await app.waitFor("3 个节点 · 更新于 刚刚");
  await app.back();
  await app.press("text:/^自动选择/ >> nth=0");
  await app.press("text:链式代理");
  await app.waitFor("还没有节点");
  const record = () => JSON.parse(kept[storeKey] ?? "null");
  const add = async (name: string) => {
    await app.press("role:button[添加节点]");
    await app.press(`id:pick-${name}`);
  };
  return { app, record, add };
}

test("a chain is built, dragged into order, applied and turned off", async () => {
  const { app, record, add } = await launch();
  await add("HK 01");
  // One node alone is not a chain yet.
  expect(await app.shows("入口")).toBe(false);
  await add("JP 01");
  await add("US 01");
  await app.waitFor("设备 → HK 01 → JP 01 → US 01 → 目标");
  await app.waitFor("中继");

  // The exit is dragged above the entry.
  await app.drag("id:grip-US 01", { y: -160 });
  await app.waitFor("设备 → US 01 → HK 01 → JP 01 → 目标");
  await app.press("role:button[应用链路]");
  await app.waitUntil(() => record().chain.join() === "US 01,HK 01,JP 01");
  // The node page shows the chain while it is active.
  await app.waitFor("已启用");

  await app.press("text:链式代理");
  await app.press("role:button[清空]");
  await app.press("role:button[关闭链路]");
  await app.waitUntil(() => record().chain.length === 0);
});

test("removing a node leaves the others, and nothing changes until applied", async () => {
  const { app, record, add } = await launch();
  await add("HK 01");
  await add("JP 01");
  await add("US 01");
  await app.press("role:button[添加节点]");
  await app.waitFor("所有节点都已加入");
  await app.press("role:button[删除] >> nth=0");
  await app.waitFor("设备 → JP 01 → US 01 → 目标");
  await app.back();
  expect(record().chain).toEqual([]);
});
