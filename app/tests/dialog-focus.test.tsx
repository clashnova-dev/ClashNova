// As the Vue shell's dialogs: one opens with the focus on itself, so that no control comes up
// ringed. Only the new subscription starts in its name field.
import { expect, test } from "nsh/test";
import { launch } from "./support.ts";

test("the new subscription dialog starts in the name field", async () => {
  const { app } = await launch();
  await app.press("role:button[Subscriptions]");
  await app.press("Add subscription");
  await app.waitFor("label:Subscription name");
  await app.keyboard.press("x");
  expect(app.value("label:Subscription name")).toBe("x");
});

test("the LAN dialogs open without a field in focus", async () => {
  const { app } = await launch();
  await app.press("role:button[LAN]");
  await app.waitFor("Pixel");

  await app.press("role:button[Settings] >> nth=1");
  await app.waitFor("label:Device name");
  await app.keyboard.press("x");
  expect(app.value("label:Device name")).toBe("Test Mac");
  await app.keyboard.press("escape");
  await app.waitFor("label:Device name", { state: "gone" });

  await app.press("role:button[Add device]");
  await app.press("Manual connect");
  await app.waitFor("label:Add by IP");
  await app.keyboard.press("x");
  expect(app.value("label:Add by IP")).toBe("");
});
