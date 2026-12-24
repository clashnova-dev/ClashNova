import { expect, test } from "nsh/test";
import { launch } from "./support.ts";

async function openLogs() {
  const launched = await launch();
  await launched.app.press("Logs");
  await launched.app.waitFor("text:/Client started/");
  return launched;
}

test("the core's log is listed with credentials hidden", async () => {
  const { app } = await openLogs();
  await app.waitFor("text:/connected example.test:443/");
  // What the client itself did is listed beside it.
  await app.waitFor("text:/token=\\[REDACTED\\]/");
  await app.waitFor("text:/\\d+ \\/ \\d+ entries/");
});

test("a search narrows the list and can be reset when nothing matches", async () => {
  const { app } = await openLogs();
  await app.type("label:Search logs", "no such line");
  await app.waitFor("No logs match these filters");
  await app.press("Reset filters");
  await app.waitFor("text:/connected example.test:443/");
});

test("copying puts the filtered lines on the clipboard", async () => {
  const { app } = await openLogs();
  await app.type("label:Search logs", "outbound");
  await app.press("Copy filtered logs");
  await app.waitFor("Copied");
  expect(app.clipboard()).toContain("connected example.test:443");
  expect(app.clipboard()!.includes("dial")).toBe(false);
});

test("a line opens in full", async () => {
  const { app } = await openLogs();
  await app.press("text:/connected example.test:443/");
  await app.waitFor("Log details");
  await app.press("Copy entry");
  await app.waitUntil(() => (app.clipboard() ?? "").includes("outbound/trojan"));
});
