// The settings page and the help page reached from it.
import { expect, test } from "nsh/test";
import { launch } from "./support.ts";

test("the appearance settings are kept and the log folder opens", async () => {
  const { app, core } = await launch();
  await app.press("Settings");
  await app.waitFor("Appearance & language");
  await app.press("role:button[Dark]");
  await app.press("role:switch[Show live speed]");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage().connection ?? "{}");
    return saved.theme === "dark" && saved.showTraySpeed === true;
  });
  await app.waitFor("/tmp/ClashNova");
  await app.press("Open folder");
  await app.waitUntil(() => core.calls.includes("open logs"));
});

test("network settings are saved only after confirming", async () => {
  const { app, core } = await launch();
  await app.press("Settings");
  await app.press("role:button[Network] >> nth=1");
  await app.waitFor("Connection settings");
  expect(app.enabled("role:button[Save network settings]")).toBe(false);
  await app.clear("label:Proxy port");
  await app.type("label:Proxy port", "2090");
  await app.press("role:button[Save network settings]");
  await app.waitFor("Save network settings?");
  expect(core.calls.some(call => call.startsWith("network "))).toBe(false);
  await app.press("role:button[Save network settings] >> nth=0");
  await app.waitFor("Network settings saved. They apply to the next connection.");
  expect(core.calls.find(call => call.startsWith("network "))).toContain('"proxyPort":2090');
});

test("arrows choose within a row of choices", async () => {
  // The headless run hands keys to the focused view only when it stands in for Linux.
  const { app } = await launch(undefined, undefined, { platform: "linux" });
  await app.press("Settings");
  await app.waitFor("Appearance & language");
  const theme = () => JSON.parse(app.storage().connection ?? "{}").theme;
  // Seventeen stops from the start: the sidebar, the page's tabs, the language, the three themes.
  for (let stop = 0; stop < 17; stop += 1) await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitUntil(() => theme() === "dark");
  await app.keyboard.press("left");
  await app.waitUntil(() => theme() === "light");
  // The focus went along with the choice, so the next arrow starts from it.
  await app.keyboard.press("left");
  await app.waitUntil(() => theme() === "system");
  await app.keyboard.press("end");
  await app.waitUntil(() => theme() === "dark");
});

test("return in the port field asks to save", async () => {
  const { app } = await launch();
  await app.press("Settings");
  await app.press("role:button[Network] >> nth=1");
  await app.waitFor("Connection settings");
  await app.clear("label:Proxy port");
  await app.type("label:Proxy port", "2090");
  await app.submit("label:Proxy port");
  await app.waitFor("Save network settings?");
});

test("the TUN options show the service's state and install after confirming", async () => {
  const { app, core } = await launch();
  await app.press("Settings");
  await app.press("role:button[Network] >> nth=1");
  await app.press("role:button[TUN]");
  await app.waitFor("Change proxy handling?");
  await app.press("Continue");
  await app.waitFor("TUN options");
  expect(core.calls).toContain("mode tun");
  expect(core.calls).toContain("install tun");
});

// A test cannot send keys to a view or register them with a system, so recording and registering
// are checked against the real host.
test("a changed shortcut is saved", async () => {
  const { app, core } = await launch();
  await app.press("Settings");
  await app.press("role:button[Shortcuts]");
  await app.waitFor("Shortcuts are disabled");
  expect(app.enabled("role:button[Save shortcuts]")).toBe(false);
  await app.press("label:Clear shortcut Show / hide window");
  await app.waitFor("Not set");
  await app.press("Save shortcuts");
  await app.waitUntil(() => core.calls.includes("save shortcuts"));
  expect(app.enabled("role:button[Save shortcuts]")).toBe(false);
});

test("help opens from the about group, filters its articles and goes back", async () => {
  const { app } = await launch();
  await app.press("Settings");
  await app.press("role:button[About]");
  await app.press("role:button[GitHub]");
  expect(app.openedUrls()).toEqual(["https://github.com/clashnova-dev/ClashNova"]);
  await app.press("View help");
  await app.waitFor("12 articles");
  await app.press("role:button[Settings & privacy]");
  expect(app.texts()).not.toContain("How do I get connected?");
  await app.press("role:button[All]");
  await app.type("label:Search help", "WebRTC");
  await app.waitFor("1 article");
  await app.press("Why does WebRTC show my local public IP?");
  expect(app.count("text:/STUN/")).toBeGreaterThan(0);
  await app.type("label:Search help", "no such words");
  await app.waitFor("No matching articles. Try another keyword or select All.");
  await app.press("Back to settings");
  await app.waitFor("Appearance & language");
});

test("closing the window only hides it, and quitting stops the core first", async () => {
  const { app, core } = await launch();
  await app.window("main").pressClose();
  expect(app.quit()).toBe(false);
  expect(app.window("main").state()?.visible).toBe(false);
  await app.reopen();
  expect(app.window("main").state()?.visible).toBe(true);
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(core.calls).toContain("shutdown");
});
