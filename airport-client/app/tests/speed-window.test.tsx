// The floating speed window Windows has in place of a tray title.
import { expect, test } from "nsh/test";
import { clash, launch } from "./support.ts";

test("on Windows the live speed setting opens its own window at the taskbar's end", async () => {
  const { app } = await launch(clash, [], { platform: "windows" });
  const speed = app.window("speed");
  expect(speed.state()).toBe(null);
  await app.press("Settings");
  await app.press("label:Show live speed");
  await app.waitUntil(() => speed.state() !== null);
  // The one display of a headless run is 1920 by 1080.
  expect(speed.state()!.bounds).toEqual({ origin: { x: 1524, y: 1036 }, size: { width: 136, height: 40 } });
  await app.press("label:Show live speed");
  await app.waitUntil(() => speed.state() === null);
});

test("the speed window opens where it was left, unless that is on no display now", async () => {
  const openedAt = async (position: { x: number; y: number }) => {
    const { app } = await launch(clash, [], {
      platform: "windows",
      storage: {
        connection: JSON.stringify({ showTraySpeed: true }),
        speedWindowPosition: JSON.stringify(position),
      },
    });
    const speed = app.window("speed");
    await app.waitUntil(() => speed.state() !== null);
    return speed.state()!.bounds.origin;
  };
  expect(await openedAt({ x: 40, y: 1040 })).toEqual({ x: 40, y: 1040 });
  expect(await openedAt({ x: 4000, y: 1040 })).toEqual({ x: 1524, y: 1036 });
});

test("other systems show the speed beside their tray icon instead", async () => {
  const { app } = await launch(clash, []);
  await app.press("Settings");
  await app.press("label:Show live speed");
  expect(app.window("speed").state()).toBe(null);
});
