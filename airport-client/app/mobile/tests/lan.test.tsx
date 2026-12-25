// The LAN screens and subscription sync with the host's `lan.*` calls, camera and file picker faked,
// and its events sent as the host would. Build the core first: see README.md.
import { expect, open, test } from "nsh/test";

const storeKey = "airport.subscription-state.v1";
const me = { alias: "测试手机", discoverable: true, acceptIncoming: true, autoAccept: true, fingerprint: "me".repeat(32), port: 53317 };
const desk = { fingerprint: "aa".repeat(32), alias: "书房电脑", address: "192.168.1.20", port: 53317, deviceType: "desktop", trusted: false };
const tablet = { fingerprint: "bb".repeat(32), alias: "平板", address: "192.168.1.30", port: 53317, deviceType: "tablet", trusted: false };

interface Options {
  devices?: (typeof desk)[];
  trusted?: { fingerprint: string; alias: string }[];
  history?: Record<string, unknown>[];
  /** What the camera reads. */
  code?: string;
  /** What `sendText` fails with. */
  refuse?: string;
  /** What the other device answers a sync with. */
  payload?: string;
}

async function launch(options: Options = {}) {
  const kept: Record<string, string> = {};
  const calls: Record<string, any>[] = [];
  const devices = options.devices ?? [desk, tablet];
  let trusted = options.trusted ?? [{ fingerprint: desk.fingerprint, alias: desk.alias }];
  const history = [...(options.history ?? [])];
  let settings = { ...me };
  let closeCamera = () => {};
  let app: any;
  const row = (fields: Record<string, unknown>) => ({
    id: `m${history.length}`,
    direction: "send",
    fingerprint: desk.fingerprint,
    alias: desk.alias,
    fileName: "",
    size: 0,
    state: "COMPLETED",
    finishedAt: Math.floor(Date.now() / 1000) + history.length,
    savePath: null,
    text: null,
    ...fields,
  });
  const lan = (request: Record<string, any>) => {
    calls.push(request);
    const ok = (value: unknown = null) => ({ ok: value });
    switch (request.cmd) {
      case "start":
      case "settings":
        return ok(settings);
      case "devices":
        return ok(devices);
      case "trusted":
        return ok(trusted);
      case "pair": {
        const found = devices.find(device => device.fingerprint === request.fingerprint)!;
        trusted = [...trusted, { fingerprint: found.fingerprint, alias: found.alias }];
        return ok();
      }
      case "unpair":
        trusted = trusted.filter(peer => peer.fingerprint !== request.fingerprint);
        return ok();
      case "setAlias":
        settings = { ...settings, alias: request.alias };
        return ok(settings);
      case "setAcceptIncoming":
        settings = { ...settings, acceptIncoming: request.on };
        return ok(settings);
      case "conversation":
        return ok(history.filter(message => message.fingerprint === request.fingerprint));
      case "sendText": {
        if (options.refuse) return { error: options.refuse };
        const sent = row({ text: request.text, size: request.text.length });
        history.push(sent);
        return ok(sent);
      }
      case "sendFile":
        history.push(row({ fileName: "报告.pdf", size: 3 * 1024 * 1024, savePath: request.path }));
        return ok();
      case "syncPull":
        return ok(options.payload);
      case "connectByQr": {
        trusted = [...trusted, { fingerprint: request.fingerprint, alias: "扫来的电脑" }];
        return ok(request.fingerprint);
      }
      case "myQr":
        return ok({ ip: "192.168.1.5", port: 53317, fingerprint: me.fingerprint, alias: settings.alias });
      default:
        return ok();
    }
  };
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
        "vpn.observe": () => ({ status: "disconnected", startedAt: null, error: null }),
        "vpn.checkConfig": () => null,
        "lan.call": (data: unknown) => lan(data as Record<string, any>),
        "lan.pickFile": () => "/tmp/报告.pdf",
        "app.scan": () =>
          new Promise<null>(resolve => {
            closeCamera = () => resolve(null);
            setTimeout(() => void app.host.send("app.scanCode", options.code), 20);
          }),
        "app.scanClose": () => {
          closeCamera();
          return null;
        },
      },
    },
    locale: "zh-CN",
  });
  const send = (event: string, payload: unknown) => app.host.send("lan.event", { event, payload });
  const sent = (cmd: string) => calls.filter(call => call.cmd === cmd);
  const subs = () => (JSON.parse(kept[storeKey] ?? "null")?.externalSubs ?? []).map((entry: string) => JSON.parse(entry));
  return { app, calls, send, sent, subs, kept };
}

async function openLan(app: any) {
  await app.press("text:/^局域网$/");
  await app.waitFor("局域网传输");
}

test("paired and nearby devices, pairing and unpairing", async () => {
  const { app, sent } = await launch();
  await openLan(app);
  await app.waitFor("已配对 · 1");
  await app.waitFor("附近设备 · 1");
  expect(app.texts()).toContain("在线");
  await app.press("role:button[配对]");
  await app.waitFor("配对成功");
  await app.waitFor("已配对 · 2");
  expect(sent("pair")[0].fingerprint).toBe(tablet.fingerprint);
  // The sweep of the subnet runs on the way in.
  expect(sent("scan").length).toBe(1);

  await app.press("role:button[设置]");
  await app.waitFor("设备名");
  await app.press("role:button[解除配对] >> nth=0");
  await app.waitFor("已配对 · 1");
  expect(sent("unpair").length).toBe(1);
});

test("settings: name, switches and a device by address", async () => {
  const { app, sent } = await launch({ devices: [], trusted: [] });
  await openLan(app);
  await app.waitFor("未发现设备");
  await app.press("role:button[设置]");
  await app.clear("label:设备名");
  await app.type("label:设备名", "客厅");
  await app.press("role:button[保存]");
  await app.waitFor("已保存");
  expect(sent("setAlias")[0].alias).toBe("客厅");

  await app.press("role:switch[接收传输]");
  await app.waitUntil(() => sent("setAcceptIncoming").length === 1);
  expect(sent("setAcceptIncoming")[0].on).toBe(false);
  // Without incoming transfers there is nothing to accept by itself.
  await app.waitUntil(() => !app.enabled("role:switch[自动接收已配对设备的文件]"));

  await app.press("text:手动连接");
  await app.waitFor("连接");
  await app.type("label:手动连接", " 192.168.1.9:53317 ");
  await app.press("role:button[连接]");
  await app.waitFor("已添加设备");
  expect(sent("addDevice")[0].address).toBe("192.168.1.9:53317");
});

test("a conversation: text, a file, and what comes in", async () => {
  const { app, send, sent } = await launch({
    history: [
      { id: "old", direction: "receive", fingerprint: desk.fingerprint, alias: desk.alias, fileName: "", size: 2, state: "COMPLETED", finishedAt: 1, savePath: null, text: "在吗" },
    ],
  });
  await openLan(app);
  await app.press("text:书房电脑");
  await app.waitFor("在吗");
  await app.type("label:输入消息…", "在的");
  await app.press("role:button[发送]");
  await app.waitFor("在的");
  expect(sent("sendText")[0].text).toBe("在的");

  await app.press("role:button[发送文件]");
  await app.waitFor("3.0 MB · 已完成");
  expect(sent("sendFile")[0].path).toBe("/tmp/报告.pdf");

  // A file on its way shows how far it is.
  await send("transfer", { id: "t1", direction: "receive", fingerprint: desk.fingerprint, fileName: "照片.jpg", size: 2048, state: "TRANSFERRING" });
  await send("progress", { id: "t1", done: 1024, total: 2048 });
  await app.waitFor("1.0 KB / 2.0 KB · 发送中");
  await send("transfer", { id: "t1", direction: "receive", fingerprint: desk.fingerprint, fileName: "照片.jpg", size: 2048, state: "COMPLETED" });
  await app.waitUntil(() => !app.texts().includes("照片.jpg"));
});

test("a text that does not go stays, to be sent again", async () => {
  const { app, sent, kept } = await launch({ refuse: "msg.lanError" });
  await openLan(app);
  await app.press("text:书房电脑");
  await app.type("label:输入消息…", "收到了吗");
  await app.press("role:button[发送]");
  await app.waitFor("收到了吗");
  await app.press("role:button[重发]");
  await app.waitUntil(() => sent("sendText").length === 2);
  await app.waitFor("role:button[重发]");
  expect(app.texts().filter((text: string) => text === "收到了吗").length).toBe(1);
  expect(kept["lan.failedTexts"]).toBe(undefined);
});

test("pairing, incoming and sync requests ask before anything happens", async () => {
  const { app, send, sent } = await launch();
  await openLan(app);
  await app.waitFor("已配对 · 1");
  await send("pair", { id: "p1", alias: "新手机" });
  await app.waitFor("配对请求");
  await app.press("role:button[接收]");
  await app.waitUntil(() => sent("respondPair").length === 1);
  expect(sent("respondPair")[0].accept).toBe(true);

  await send("incoming", { id: "i1", alias: "书房电脑", files: [{ name: "a.zip", size: 1536 }], text: null });
  await app.waitFor("收到传输请求");
  await app.waitFor("来自 书房电脑\n\na.zip · 1.5 KB");
  await app.press("role:button[拒绝]");
  await app.waitUntil(() => sent("respondIncoming").length === 1);
  expect(sent("respondIncoming")[0].accept).toBe(false);

  await send("sync", { id: "s1", alias: "书房电脑" });
  await app.waitFor("同步请求");
  await app.press("role:button[允许]");
  await app.waitUntil(() => sent("respondSync").length === 1);
  const answer = sent("respondSync")[0];
  expect(answer.accept).toBe(true);
  expect(JSON.parse(answer.payload).v).toBe(1);
});

test("a sync takes the other device's subscriptions and selection", async () => {
  const profile = {
    outbounds: [
      { type: "shadowsocks", tag: "HK 01", server: "hk.example.com", server_port: 8388, method: "aes-128-gcm", password: "p" },
      { type: "shadowsocks", tag: "JP 01", server: "jp.example.com", server_port: 8388, method: "aes-128-gcm", password: "p" },
    ],
  };
  const payload = JSON.stringify({
    v: 1,
    subs: [{ name: "公司订阅", url: "https://sub.example.com/a", content: JSON.stringify(profile) }],
    sel: { activeUrl: "https://sub.example.com/a", node: "JP 01", chain: ["HK 01", "gone"] },
  });
  const { app, sent, subs, kept } = await launch({ payload });
  await app.press("text:/^订阅$/");
  await app.press("role:button[局域网同步]");
  await app.waitFor("从另一台设备拉取自建订阅和当前选择（需对方确认，无需配对）");
  await app.press("role:button[同步] >> nth=0");
  await app.waitFor("已同步 1 个订阅");
  expect(sent("syncPull")[0].fingerprint).toBe(desk.fingerprint);
  await app.waitFor("公司订阅");
  expect(subs()[0].name).toBe("公司订阅");
  const record = JSON.parse(kept[storeKey]);
  expect(record.selectedNodeId).toBe("JP 01");
  expect(record.chain).toEqual(["HK 01"]);
});

test("this device's code, and scanning another's", async () => {
  const fingerprint = "cc".repeat(32);
  const { app, sent } = await launch({ code: `clashnova://lan?v=1&ip=192.168.1.40&port=53318&fp=${fingerprint}&alias=PC` });
  await openLan(app);
  await app.press("role:button[我的二维码]");
  await app.waitFor("192.168.1.5:53317");
  await app.press("role:button[完成]");
  await app.press("role:button[扫码连接]");
  await app.waitFor("还没有消息");
  expect(sent("connectByQr")[0]).toEqual({ cmd: "connectByQr", ip: "192.168.1.40", port: 53318, fingerprint });
});

test("a scanned subscription link fills the add dialog", async () => {
  const { app } = await launch({ code: "clash://install-config?url=https%3A%2F%2Fsub.example.com%2Fscan" });
  await app.press("text:/^订阅$/");
  await app.press("role:button[添加订阅]");
  await app.waitFor("订阅链接");
  await app.press("role:button[扫描二维码]");
  await app.waitUntil(() => app.value("label:订阅链接") === "https://sub.example.com/scan");
});
