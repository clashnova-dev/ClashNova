import { expect, test } from "nsh/test";
import { kept, launch } from "./support.ts";

/** A subscription that routes on its own, so no built-in rules are added to it. */
const routed = {
  ...kept,
  raw: JSON.stringify({
    outbounds: [
      { type: "selector", tag: "select", outbounds: ["Office"] },
      { type: "socks", tag: "Office", server: "127.0.0.1", server_port: 1080 },
    ],
    route: { rules: [{ domain: ["local.test"], outbound: "direct" }], final: "select" },
  }),
};

async function openRules(stored: object = kept) {
  const launched = await launch(undefined, [stored]);
  await launched.app.press("Connections");
  await launched.app.press("label:Rules");
  await launched.app.waitFor("FINAL");
  return launched;
}

const shows = (texts: string[], part: string) => texts.some(text => text.includes(part));

test("the rules the core would run are listed with where they come from", async () => {
  const { app } = await openRules();
  await app.waitFor("IP-PRIVATE");
  await app.waitFor("Built-in >> nth=0");
  await app.waitFor("3 entries");
});

test("switching a built-in rule set off changes the list", async () => {
  const { app } = await openRules();
  expect(shows(app.texts(), "geosite-cn")).toBe(true);
  await app.press("label:China sites direct (geosite)");
  await app.waitUntil(() => !shows(app.texts(), "geosite-cn"));
});

test("a search narrows the rules", async () => {
  const { app } = await openRules(routed);
  await app.waitFor("local.test");
  await app.type("label:Search content, type or target", "final");
  await app.waitUntil(() => !app.texts().includes("local.test"));
  await app.waitFor("1 entries");
});

test("a rule added to the subscription is saved with it", async () => {
  const { app, list } = await openRules(routed);
  await app.press("Edit rules");
  await app.type("label:Rule content", "example.org");
  await app.press("Add rule");
  await app.press("Save");
  await app.waitUntil(() => list()?.[0]?.providerAutoUpdate === false);
  expect(JSON.parse(list()[0].raw).route.rules).toEqual([
    { domain: ["local.test"], outbound: "direct" },
    { domain_suffix: ["example.org"], outbound: "direct" },
  ]);
  await app.waitFor("example.org");
});

test("a rule set is added from an address and removed again", async () => {
  const { app, core } = await openRules();
  const sets = () => (core.settings.customRuleSets ?? []) as { name: string; target: string }[];
  await app.press("User rule sets >> nth=0");
  await app.press("Add rule set");
  await app.type("label:Name", "Ads");
  await app.type("label:Rule-set URL", "https://example.test/ads.srs");
  await app.press("Save and apply");
  await app.waitUntil(() => sets().length === 1);
  expect(sets()[0]).toMatchObject({ name: "Ads", target: "direct" });
  expect(core.calls.includes("import https://example.test/ads.srs false")).toBe(true);
  await app.waitFor("text:/File size: 2.0 KiB/");
  await app.press("Delete");
  await app.waitFor("text:/Delete this user rule set/");
  // By role: the confirmation and its title are called "Delete" too. Its button comes first; the
  // list's one is covered by it.
  await app.press("role:button[Delete] >> nth=0");
  await app.waitUntil(() => sets().length === 0);
});
