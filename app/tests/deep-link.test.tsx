// clashnova:// and clash:// links: pages they open and imports that wait for a yes.
import { expect, test } from "nsh/test";
import { clash, kept, launch } from "./support.ts";

const address = "https://sub.example.com/x?token=abc";
const link = `clash://install-config?url=${encodeURIComponent(address)}&name=Travel`;

test("a link that launches the app asks before importing", async () => {
  const { app, list, downloaded } = await launch(clash, [], { link });
  await app.waitFor("Confirm subscription import");
  await app.waitFor("sub.example.com");
  expect(app.shows("Travel")).toBe(true);
  expect(downloaded).toEqual([]);
  await app.press("role:button[Import]");
  await app.waitUntil(() => list()?.[0]?.name === "Travel");
  expect(downloaded).toEqual([address]);
  await app.waitFor("Confirm subscription import", { state: "gone" });
});

test("cancelling a link import downloads nothing", async () => {
  const { app, downloaded } = await launch(clash, []);
  await app.openWithUrl(link);
  await app.press("role:button[Cancel]");
  await app.waitFor("Confirm subscription import", { state: "gone" });
  expect(downloaded).toEqual([]);
});

test("links open pages, and an unusable one is refused", async () => {
  const { app } = await launch(clash, [kept]);
  await app.waitFor("Office");
  await app.openWithUrl("clashnova://settings");
  await app.waitFor("Appearance & language");
  await app.openWithUrl("clash://other?url=https%3A%2F%2Fsub.example.com");
  await app.waitFor("This link can't be used");
});

test("a one-time code is exchanged with the account server", async () => {
  const code = "clashnova://subscription/import?code=abcdefgh12345678";
  const without = await launch(clash, []);
  await without.app.openWithUrl(code);
  await without.app.press("role:button[Import]");
  await without.app.waitFor("text:/server/i >> nth=0");
  expect(without.downloaded).toEqual([]);

  const { app, list, downloaded } = await launch(clash, [], {
    server: "https://account.example.com",
    network: {
      "POST https://account.example.com/api/v1/app/subscription-import-codes/redeem": {
        body: { data: { name: "From account", url: address } },
      },
    },
  });
  await app.openWithUrl(code);
  await app.press("role:button[Import]");
  await app.waitUntil(() => list()?.[0]?.name === "From account");
  expect(downloaded).toEqual([address]);
});
