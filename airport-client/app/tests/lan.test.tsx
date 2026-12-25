// The LAN page over a stand-in transfer service: a paired device out of sight and its history.
import { expect, test } from "nsh/test";
import { launch } from "./support.ts";

async function openLan(platform?: "linux") {
  const launched = await launch(undefined, undefined, { platform });
  await launched.app.press("role:button[LAN]");
  await launched.app.waitFor("Pixel");
  return launched;
}

test("deleting a message says whether a file goes with it", async () => {
  const { app, core } = await openLan();
  await app.press("text:Pixel");
  await app.waitFor("hello from here");

  await app.rightClick("hello from here");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("Delete this item? No files will be deleted.");
  await app.press("role:button[Cancel]");
  expect(core.calls.some(call => call.startsWith("lan delete"))).toBe(false);

  await app.rightClick("label:Open file · photo.jpg");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("Delete this item and the original file?");
  await app.press("role:button[Delete]");
  await app.waitUntil(() => core.calls.includes("lan delete f1"));
  await app.waitFor("label:Open file · photo.jpg", { state: "gone" });
});

test("a message's menu opens from the keyboard", async () => {
  // The headless run hands keys to the focused view only when it stands in for Linux.
  const { app } = await openLan("linux");
  await app.press("text:Pixel");
  await app.waitFor("hello from here");
  // Shift+F10 asks whatever has the focus for its menu; Tab until that is a message.
  for (let stop = 0; stop < 40 && !app.shows("role:menuitem[Delete]"); stop += 1) {
    await app.keyboard.press("tab");
    await app.keyboard.press("shift+f10");
  }
  await app.waitFor("role:menuitem[Copy]");
});

test("the device name is saved and a device is added by its address", async () => {
  const { app, core } = await openLan();
  await app.press("role:button[Settings] >> nth=1");
  await app.clear("label:Device name");
  await app.type("label:Device name", "Study");
  await app.press("role:button[Save]");
  await app.waitUntil(() => core.calls.includes("lan alias Study"));

  await app.press("role:button[Add device]");
  await app.press("Manual connect");
  await app.type("label:Add by IP", "192.168.1.30");
  await app.submit("label:Add by IP");
  await app.waitUntil(() => core.calls.includes("lan add 192.168.1.30"));
});

test("the general settings show where received files go", async () => {
  const { app } = await launch();
  await app.press("Settings");
  await app.waitFor("/tmp/ClashNova-received");
});
