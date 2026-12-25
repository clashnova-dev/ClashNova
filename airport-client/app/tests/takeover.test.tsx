// The first start after the Tauri shell: what it kept in the settings file carries over, once.
import { expect, test } from "nsh/test";
import { kept, launch } from "./support.ts";

// A node of its own, so the profile that connects tells which subscription is in use.
const second = {
  ...kept,
  id: "second",
  name: "Home",
  raw: JSON.stringify({ outbounds: [{ type: "socks", tag: "Attic", server: "127.0.0.1", server_port: 1081 }] }),
};

/** As the Tauri shell writes it (src/lib/preferences.ts). */
const preferences = {
  version: 1,
  locale: "zh-CN",
  showTraySpeed: false,
  theme: "system",
  baseUrl: "",
  email: "",
  connectionMode: "manual",
  routeMode: "rule",
  activeProfileId: "kept",
  nodeSort: "default",
  probeConcurrency: 16,
  chinaGeosite: true,
  adBlock: false,
  selectedNodes: {},
  chains: {},
  chainGroups: {},
};

test("the language, the connection mode and the subscription in use are taken over", async () => {
  const { app, core } = await launch(undefined, [kept, second], {
    preset: { preferences, activeSubscriptionId: "second" },
    stay: true,
  });
  await app.waitFor("订阅");
  // The first button of this name is the sidebar's "connections" page.
  await app.press("role:button[连接] >> nth=1");
  await app.waitUntil(() => core.calls.includes("connect manual"));
  expect(core.saved.at(-1)).toContain("Attic");
});

test("a later start keeps what was chosen since", async () => {
  const { app, core } = await launch(undefined, [kept], {
    preset: { preferences },
    storage: { connection: JSON.stringify({ connectionMode: "system" }) },
  });
  // The page is found by its English name, so the language was left alone.
  await app.waitFor("Office");
  await app.press("Overview");
  await app.press("role:button[Connect] >> nth=0");
  await app.waitUntil(() => core.calls.includes("connect system"));
});

// What the system then does with the new entry is the host's, which the headless runner lacks.
test("the old login entry is taken over once", async () => {
  const first = await launch(undefined, [kept], { legacyAutostart: true });
  await first.app.waitUntil(() => first.core.calls.includes("take over autostart"));
  await first.app.press("Settings");
  await first.app.waitFor("Launch at login");
  expect(first.app.accessibility("label:Launch at login")).toMatchObject({ disabled: false });
  const later = await launch(undefined, [kept], { legacyAutostart: true, storage: { autostartTakenOver: "1" } });
  await later.app.press("Settings");
  await later.app.waitFor("Launch at login");
  expect(later.core.calls).not.toContain("take over autostart");
});
