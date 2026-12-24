// The network page: the quality of the node in use, and the security side with its check, repair and
// speed test.
import { expect, test } from "nsh/test";
import { clash, kept, launch } from "./support.ts";

async function openNetwork() {
  const launched = await launch(clash, [kept]);
  await launched.app.waitFor("Office");
  await launched.app.press("Network");
  await launched.app.waitFor("Network quality");
  return launched;
}

async function openSecurity() {
  const launched = await openNetwork();
  await launched.app.press("role:button[Network security]");
  await launched.app.waitFor("Proxy handling");
  return launched;
}

test("a quality check measures the node in use and releases the test core", async () => {
  const { app, core } = await openNetwork();
  await app.press("role:button[Check network quality]");
  await app.waitFor("text:/60 ms/");
  await app.waitUntil(() => app.enabled("role:button[Check network quality]"));
  expect(core.probes).toContain("begin Office");
  expect(core.probes).not.toContain("speed");
  expect(core.probes.filter(entry => entry === "end").length).toBe(
    core.probes.filter(entry => entry.startsWith("begin ")).length
  );
});

test("the bandwidth is measured only when asked for", async () => {
  const { app, core } = await openNetwork();
  await app.press("role:checkbox[Include download / upload test (uses subscription data)]");
  await app.press("role:button[Check network quality]");
  await app.waitFor("text:/186/");
  await app.waitFor("text:/42/");
  expect(core.probes).toContain("speed");
});

test("the security check reads the network and the speed test reports both directions", async () => {
  const { app, core } = await openSecurity();
  await app.press("role:button[Run check] >> nth=0");
  await app.waitFor("Reachable");
  expect(core.calls).toContain("network check");
  // What a STUN server saw, with no connection to compare it against.
  await app.waitFor("Public address 8.8.4.4; exit unverified");
  await app.press("role:button[Speed test]");
  await app.waitFor("Data used");
  expect(core.probes).not.toContain("speed");
  await app.press("role:button[Start test]");
  await app.waitFor("role:button[Test again]");
  await app.waitFor("text:/186/");
  await app.waitFor("text:/42/");
});

test("a repair clears the DNS cache only after confirming", async () => {
  const { app, core } = await openSecurity();
  core.calls.push("dns broken");
  await app.press("role:button[Repair]");
  await app.waitFor("Problem");
  await app.press("role:button[One-click repair]");
  await app.waitFor("role:button[Continue]");
  expect(core.calls).not.toContain("flush dns");
  await app.press("role:button[Continue]");
  await app.waitFor("Fixed");
  expect(core.calls).toContain("flush dns");
});

test("the exit address names its country in the app's language", async () => {
  const { app } = await launch(clash, [kept]);
  await app.waitFor("Office");
  await app.press("Overview");
  await app.waitFor("text:/Japan · Tokyo/", { timeout: 20000 });
});
