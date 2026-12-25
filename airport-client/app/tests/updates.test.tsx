// Looking for a newer version and installing it. The native side is a stand-in: judging the
// manifest, the download and the swap of the app are the extension's own tests.
import { expect, test } from "nsh/test";
import { kept, launch } from "./support.ts";

const offer = { version: "9.9.9", notes: "Faster starts" };

async function openUpdates(options: Parameters<typeof launch>[2] = {}) {
  const launched = await launch(undefined, [], options);
  await launched.app.press("Settings");
  await launched.app.press("role:button[Updates]");
  return launched;
}

/** The calls of an update, in the order they were made. */
const steps = (calls: string[]) =>
  calls.filter(call => /update|^connect|^disconnect|^shutdown/.test(call) && !call.startsWith("check"));

test("an offered version is installed after confirming, and the app restarts", async () => {
  const { app, core } = await openUpdates({ update: { offer } });
  await app.press("Check for updates");
  await app.waitFor("Update available: 9.9.9");
  expect(app.texts()).toContain("Faster starts");
  await app.press("Download and install");
  await app.waitFor("Install and restart the client?");
  expect(steps(core.calls)).toEqual([]);
  await app.press("role:button[Download and install] >> nth=0");
  // Restarting itself happens in the host, which the headless runner stands in for.
  await app.waitUntil(() => core.calls.includes("shutdown"));
  // The connection stays up until the download is done, and the core is stopped before leaving.
  expect(steps(core.calls)).toEqual(["download update", "disconnect", "install update", "shutdown"]);
  expect(core.settings.appUpdateResume).toMatchObject({ connected: false, version: "9.9.9" });
});

test("a failed install reports why and leaves the app running", async () => {
  const { app, core } = await openUpdates({ update: { offer, installError: "nsh.updatesManual" } });
  await app.press("Check for updates");
  await app.waitFor("Update available: 9.9.9");
  await app.press("Download and install");
  await app.press("role:button[Download and install] >> nth=0");
  await app.waitFor("text:/cannot replace itself/");
  expect(steps(core.calls)).toEqual(["download update", "disconnect", "install update"]);
  expect(core.settings.appUpdateResume).toBe(null);
});

test("a build without a source says so, and an up-to-date one too", async () => {
  const none = await openUpdates({ update: { checkError: "nsh.updatesNoSource" } });
  await none.app.press("Check for updates");
  await none.app.waitFor("text:/no update source/");
  const latest = await openUpdates();
  await latest.app.press("Check for updates");
  await latest.app.waitFor("You are on the latest version");
});

test("the update choices are saved", async () => {
  const { app, core } = await openUpdates();
  const saved = () => core.settings.appUpdateSettings;
  await app.press("label:Check at startup and periodically");
  await app.waitUntil(() => saved() !== undefined);
  expect(saved()).toMatchObject({ automatic: false, intervalHours: 6, viaProxy: false });
  await app.clear("label:Check interval (hours)");
  await app.type("label:Check interval (hours)", "24");
  await app.submit("label:Check interval (hours)");
  await app.waitUntil(() => (saved() as { intervalHours: number }).intervalHours === 24);
  await app.press("label:Check and download through current proxy");
  await app.waitUntil(() => (saved() as { viaProxy: boolean }).viaProxy);
  await app.waitFor("Update settings saved");
});

test("an update that interrupted a connection reconnects once", async () => {
  const { app, core } = await launch(undefined, [kept], {
    preset: { appUpdateResume: { connected: true, version: "9.9.9", at: Date.now() } },
  });
  await app.waitUntil(() => core.calls.some(call => call.startsWith("connect ")));
  expect(core.settings.appUpdateResume).toBe(null);
});
