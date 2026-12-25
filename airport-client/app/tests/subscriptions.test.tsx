// The rebuilt shell and subscriptions page. The download and the saved file are stand-ins; parsing,
// the converter and the core's pre-check are the real ones.
import { expect, test } from "nsh/test";
import { clash, kept, launch } from "./support.ts";

const rejected = JSON.stringify({
  outbounds: [
    {
      type: "shadowsocks",
      tag: "Broken",
      server: "127.0.0.1",
      server_port: 443,
      method: "not-a-cipher",
      password: "x",
    },
    { type: "socks", tag: "Working", server: "127.0.0.1", server_port: 1080 },
  ],
});

async function add(app: Awaited<ReturnType<typeof launch>>["app"], name: string, address: string) {
  await app.press("Add subscription");
  await app.type("text:For example: Everyday", name);
  await app.type("text:https://example.com/subscribe", address);
  await app.press("Import & use");
}

test("connecting and disconnecting from the overview", async () => {
  const { app, core } = await launch(clash, [kept]);
  await app.waitFor("Office");
  await app.press("Overview");
  await app.waitFor("Click to connect", { timeout: 20000 });
  await app.press("Connect >> nth=0");
  await app.waitFor("text:/Connected · Office/");
  await app.waitFor("Browsing through Office");
  await app.waitFor("1.5");
  expect(core.calls).toContain("connect system");
  // The config the core got listens where the native side said.
  expect(JSON.parse(core.saved.at(-1)!).inbounds[0].listen_port).toBe(2081);
  await app.press("Disconnect");
  await app.waitFor("Click to connect");
  expect(core.calls.at(-1)).toBe("disconnect");
});

test("a restart after a crash connects again and says so", async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => (release = resolve));
  const { app, core } = await launch(clash, [kept], { restoring: held });
  await app.waitFor("Client recovered from an unexpected exit. Reconnecting…", { timeout: 20000 });
  await app.press("Dismiss notification");
  await app.waitFor("Client recovered from an unexpected exit. Reconnecting…", { state: "gone" });
  release();
  await app.waitFor("text:/Connected · Office/");
  expect(core.calls.filter(call => call.startsWith("connect ")).length).toBe(1);
});

test("changing the routing mode saves a new config", async () => {
  const { app, core } = await launch(clash, [kept]);
  await app.waitFor("Office");
  await app.press("Overview");
  await app.waitFor("Click to connect", { timeout: 20000 });
  const before = core.saved.length;
  await app.press("Global");
  await app.waitUntil(() => core.saved.length > before);
  expect(JSON.parse(core.saved.at(-1)!).route.final).toBe("select");
});

test("the sidebar and the empty subscriptions page read as in the Tauri shell", async () => {
  const { app } = await launch();
  for (const label of ["Overview", "Nodes", "Connections", "Logs", "Network", "LAN", "Settings"])
    expect(app.shows(label)).toBe(true);
  await app.waitFor("My subscriptions");
  await app.waitFor("0 subscription(s)");
  await app.waitFor("Paste a subscription URL or import a local file.");
  await app.waitFor("Disconnected");
});

test("adding by address imports, saves and starts using the subscription", async () => {
  const { app, list } = await launch();
  await add(app, "Everyday", "https://example.test/sub?token=1");
  await app.waitFor("Everyday", { timeout: 20000 });
  await app.waitFor("Remote · example.test");
  await app.waitFor("In use");
  await app.waitFor("Active");
  await app.waitFor("1.0 MB / 10.0 MB");
  const [profile] = list();
  expect(profile.url).toBe("https://example.test/sub?token=1");
  expect(profile.sourceRaw).toBe(clash);
  // The bundled converter turned the Clash document into a sing-box profile.
  expect(profile.raw.includes('"trojan"')).toBe(true);
  expect(app.shows("Add subscription >> nth=1")).toBe(false);
});

test("a node the core rejects is left out and named", async () => {
  const { app, list } = await launch(rejected);
  await add(app, "Mixed", "https://example.test/mixed");
  await app.waitFor("text:/Broken \\(sing-box validation failed\\)/", { timeout: 20000 });
  expect(list()[0].raw.includes("Broken")).toBe(false);
  expect(list()[0].raw.includes("Working")).toBe(true);
  // The activity log names it too, after the notice is gone.
  await app.press("Dismiss notification");
  await app.press("Logs");
  await app.waitFor("text:/WARN.*Broken|Broken \\(sing-box validation failed\\)/ >> nth=0");
});

test("adding while connected asks before dropping the connection", async () => {
  const { app, core, list } = await launch(clash, [kept]);
  await app.press("Overview");
  await app.press("Connect >> nth=0");
  await app.waitFor("text:/Connected · Office/");
  await app.press("Subscriptions");
  await add(app, "Second", "https://example.test/second");
  await app.waitFor("Switch subscription?");
  // The question's Cancel; the dialog's own is off while it waits.
  await app.press("Cancel >> nth=0");
  await app.waitFor("Switch subscription?", { state: "gone" });
  expect(list()).toBe(null);
  expect(core.calls).not.toContain("disconnect");
  await app.press("Import & use");
  await app.waitFor("Switch subscription?");
  // The dialog's button says it is importing, so this is the question's.
  await app.press("Import & use");
  await app.waitUntil(() => list() !== null);
  expect(list().map((item: { name: string }) => item.name)).toEqual(["Office", "Second"]);
  expect(core.calls).toContain("disconnect");
});

test("a subscription with providers is re-read on their period", async () => {
  let served = 0;
  const provider = () =>
    `proxies:\n  - {name: Fresh${++served}, type: trojan, server: 127.0.0.1, port: 443, password: example-password}`;
  const sourceRaw = `proxy-providers:
  pool: {type: http, url: "https://example.test/pool", interval: 1}
proxy-groups:
  - {name: Proxy, type: select, use: [pool]}
rules: ["MATCH,Proxy"]`;
  const { app, core, list } = await launch(clash, [{ ...kept, sourceRaw }], { provider });
  await app.waitUntil(() => Boolean(core.saved.at(-1)?.includes("Fresh")), { timeout: 20000 });
  expect(list()[0].raw.includes("Fresh")).toBe(true);
});

test("removing asks first", async () => {
  const { app, list } = await launch(clash, [kept]);
  await app.waitFor("Office");
  await app.waitFor("2.0 GB / 4.0 GB");
  await app.press("Remove Office");
  await app.waitFor("text:/Office/ >> nth=0");
  await app.press("Cancel");
  expect(list()).toBe(null);
  await app.press("Remove Office");
  await app.press("Remove subscription >> nth=0");
  await app.waitFor("0 subscription(s)");
  expect(list()).toEqual([]);
});

test("a failed import is explained in the dialog, in the chosen language", async () => {
  const { app, list } = await launch("{}");
  await app.press("Settings");
  await app.press("English");
  await app.press("简体中文");
  await app.press("订阅");
  await app.press("添加订阅");
  await app.type("text:例如：日常使用", "空的");
  await app.type("text:https://example.com/subscribe", "https://example.test/empty");
  await app.press("导入并启用");
  await app.waitFor("text:/sing-box/", { timeout: 20000 });
  expect(app.shows("error.subscriptionNotSingBox")).toBe(false);
  expect(list()).toBe(null);
});

test("an address is downloaded again once its period has passed", async () => {
  const hourly = { ...kept, autoUpdateHours: 1, updatedAt: "2026-01-02T00:00:00.000Z" };
  const edited = { ...hourly, id: "edited", name: "Edited", providerAutoUpdate: false };
  const clock = { time: new Date("2026-01-02T05:00:00Z") };
  const { app, downloaded, list } = await launch(kept.raw, [hourly, edited], { clock });
  await app.waitFor("Office");
  // Overdue at startup still waits a minute.
  expect(downloaded.length).toBe(0);
  await app.clock!.runFor(61_000);
  await app.waitUntil(() => list() !== null, { timeout: 20000 });
  expect(downloaded).toEqual([hourly.url]);
  const [renewed, untouched] = list();
  expect(renewed.updatedAt > "2026-01-02T05:00:00").toBe(true);
  expect(renewed.usage.total).toBe(10485760);
  // The hand-edited one is left for a manual refresh.
  expect(untouched.updatedAt).toBe(edited.updatedAt);
});

const sourced = { ...kept, sourceRaw: kept.raw };

test("a secondary press on a card offers the editing actions", async () => {
  const { app, list, downloaded } = await launch(clash, [sourced]);
  await app.waitFor("Office");
  await app.rightClick("Office");
  for (const label of ["Use subscription", "Share subscription", "Edit info", "Edit file", "Edit nodes"])
    await app.waitFor(label);
  await app.press("role:menuitem[Edit info]");
  await app.clear("label:Subscription name");
  await app.type("label:Subscription name", "Renamed");
  await app.press("Save");
  await app.waitFor("Renamed");
  expect(list()[0].name).toBe("Renamed");
  // A new name alone downloads nothing.
  expect(downloaded).toEqual([]);
});

test("the source file is edited, formatted and saved as written", async () => {
  const { app, list } = await launch(clash, [sourced]);
  await app.waitFor("Office");
  await app.rightClick("Office");
  await app.press("role:menuitem[Edit file]");
  await app.waitFor("Edit source · Office");
  await app.press("Format");
  await app.press("Save");
  await app.waitUntil(() => list() !== null, { timeout: 20000 });
  expect(list()[0].sourceRaw).toBe(JSON.stringify(JSON.parse(kept.raw), null, 2));
  await app.waitFor("Edit source · Office", { state: "gone" });
});

test("a node is removed and another added from a share link", async () => {
  const { app, list } = await launch(clash, [sourced]);
  await app.waitFor("Office");
  await app.rightClick("Office");
  await app.press("role:menuitem[Edit nodes]");
  await app.waitFor("1 nodes");
  await app.type("text:One URI per line (Base64 supported)", "trojan://example-password@127.0.0.1:443#Added");
  await app.press("Delete node");
  await app.waitFor("No nodes");
  await app.press("Save");
  await app.waitUntil(() => list() !== null, { timeout: 20000 });
  const [profile] = list();
  const tags = JSON.parse(profile.raw).outbounds.map((node: { tag: string }) => node.tag);
  expect(tags.includes("Added")).toBe(true);
  expect(tags.includes("Office")).toBe(false);
  // A hand edited list is not overwritten by the next scheduled download.
  expect(profile.providerAutoUpdate).toBe(false);
});
