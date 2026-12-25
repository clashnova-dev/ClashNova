// The nodes page: the grid, latency tests, choosing a node and the chain editor.
import { expect, test } from "nsh/test";
import { clash, kept, launch } from "./support.ts";

const socks = (tag: string, port: number) => ({ type: "socks", tag, server: "127.0.0.1", server_port: port });
const trio = {
  ...kept,
  id: "trio",
  name: "Trio",
  raw: JSON.stringify({ outbounds: [socks("JP Tokyo", 1080), socks("US Seattle", 1081), socks("HK Down", 1082)] }),
};

async function openNodes(stored: object[] = [trio], platform?: "linux") {
  const launched = await launch(clash, stored, { platform });
  await launched.app.waitFor("Trio");
  await launched.app.press("Nodes");
  await launched.app.waitFor("Test all", { timeout: 20000 });
  return launched;
}

test("testing every node shows each latency and a summary", async () => {
  const { app, core } = await openNodes();
  await app.waitFor("Automatic");
  await app.waitFor("Checks after connecting");
  await app.press("Test all");
  await app.waitFor("80 ms");
  await app.waitFor("100 ms");
  await app.waitFor("Timeout");
  await app.waitFor("text:/2 \\/ 3 passed/");
  expect(core.probes).toEqual(["begin JP Tokyo,US Seattle,HK Down", "end"]);
});

test("a search narrows the grid and the test covers the matches", async () => {
  const { app, core } = await openNodes();
  await app.type("text:Search by name or region", "seattle");
  await app.waitFor("Test matches");
  expect(app.shows("JP Tokyo")).toBe(false);
  await app.press("Test matches");
  await app.waitFor("100 ms");
  expect(core.probes[0]).toBe("begin US Seattle");
});

test("choosing a node puts it in use", async () => {
  const { app, core } = await openNodes();
  await app.press("text:US Seattle");
  await app.waitFor("socks · In use");
  await app.press("Overview");
  await app.waitFor("Click to connect");
  await app.press("Connect >> nth=0");
  await app.waitFor("Browsing through US Seattle");
  expect(core.saved.at(-1)!.includes("US Seattle")).toBe(true);
});

test("arrows move between the cards", async () => {
  // The headless run hands keys to the focused view only when it stands in for Linux.
  const { app } = await openNodes([trio], "linux");
  await app.waitFor("Automatic");
  // Puts the keyboard in the search box, four stops before the first card. The grid reads:
  // Automatic, JP Tokyo, US Seattle, HK Down.
  await app.type("label:Search nodes", "u");
  await app.clear("label:Search nodes");
  for (let stop = 0; stop < 4; stop += 1) await app.keyboard.press("tab");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.accessibility("role:radio >> nth=2")?.checked === "true");
  await app.keyboard.press("left");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.accessibility("role:radio >> nth=1")?.checked === "true");
});

test("a chain built in the editor applies and shows on the overview", async () => {
  const { app } = await openNodes();
  await app.press("Proxy chain");
  await app.press("Add node");
  await app.press("JP Tokyo");
  await app.press("Add node");
  await app.press("US Seattle");
  await app.waitFor("Entry");
  await app.waitFor("Exit");
  await app.type("text:Chain name", "Two hops");
  await app.press("Apply chain");
  await app.press("Overview");
  await app.waitFor("text:JP Tokyo → US Seattle >> nth=0");
});

test("dragging a hop by its grip reorders the chain", async () => {
  const { app } = await openNodes();
  await app.press("Proxy chain");
  for (const name of ["JP Tokyo", "US Seattle"]) {
    await app.press("Add node");
    await app.press(name);
  }
  await app.waitFor("Device → JP Tokyo → US Seattle → Target");
  // One row and its arrow down.
  await app.drag("id:grip-JP Tokyo", { x: 0, y: 70 });
  await app.waitFor("Device → US Seattle → JP Tokyo → Target");
});

test("a node's TLS settings are kept with the subscription", async () => {
  const trojan = {
    type: "trojan",
    tag: "JP Tokyo",
    server: "127.0.0.1",
    server_port: 443,
    password: "example-password",
    tls: { enabled: true, server_name: "example.test" },
  };
  const { app, list } = await openNodes([{ ...trio, raw: JSON.stringify({ outbounds: [trojan] }) }]);
  await app.press("Node TLS settings");
  await app.press("label:TLS fingerprint");
  await app.press("chrome");
  await app.press("Save");
  await app.waitUntil(() => list() !== null, { timeout: 20000 });
  expect(list()[0].tlsOverrides).toEqual({ "JP Tokyo": { fingerprint: "chrome" } });
});
