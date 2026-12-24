import { expect, test } from "nsh/test";
import { launch } from "./support.ts";

async function openConnections() {
  const launched = await launch();
  await launched.app.press("Connections");
  await launched.app.waitFor("Safari");
  return launched;
}

test("the applications behind the connections are listed", async () => {
  const { app } = await openConnections();
  await app.waitFor("curl");
  await app.waitFor("2.0 KB/s");
});

test("a policy is picked, saved and shown on the row", async () => {
  const { app, core } = await openConnections();
  await app.press("label:Safari · Network policy");
  await app.waitFor("Active conns");
  await app.press("label:Block");
  await app.press("Save policy");
  await app.waitUntil(() => core.calls.includes("policy Safari block"));
  await app.waitFor("Saved successfully");
});

test("an application's connections open with their details and can be closed", async () => {
  const { app, core } = await openConnections();
  await app.press("label:curl · Conns");
  await app.waitFor("api.example.test:443");
  expect(app.texts().includes("example.test:443")).toBe(false);
  await app.press("api.example.test:443");
  await app.waitFor("Routing");
  await app.press("Close connection");
  await app.waitUntil(() => core.calls.includes("close 7 a2"));
});

test("closing all connections asks first", async () => {
  const { app, core } = await openConnections();
  await app.press("label:Conns");
  await app.waitFor("example.test:443");
  await app.press("Close all");
  await app.waitFor("text:/Active downloads and requests will/");
  expect(core.calls.some(call => call.startsWith("close "))).toBe(false);
  await app.press("Close all >> nth=1");
  await app.waitUntil(() => core.calls.includes("close 7 all"));
});

test("a search narrows the list", async () => {
  const { app } = await openConnections();
  await app.type("label:Filter connections", "saf");
  await app.waitFor("Safari");
  expect(app.texts().includes("curl")).toBe(false);
});
