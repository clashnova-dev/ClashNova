import "./src/polyfills.ts";
import { effect, mount, platform, UrlScheme } from "nsh";
import { Application, Tray, Window, type WindowRef } from "nsh/desktop";
import { restoreLocale } from "./src/i18n.ts";
import { startRuleSetUpdates } from "./src/services/custom-rules.ts";
import { startLan } from "./src/services/lan-sync.ts";
import { loadNotificationPreference } from "./src/services/notifications.ts";
import { followSpeed, trayOptions } from "./src/services/tray.ts";
import { hideWindow, quit, setMainWindow, showWindow } from "./src/services/window.ts";
import { SpeedWindow } from "./src/components/SpeedWindow.tsx";
import { Shell } from "./src/Shell.tsx";
import { loadServer } from "./src/stores/account.ts";
import { followConnection, recoverFromCrash, restoreMode, startAnnouncing } from "./src/stores/connection.ts";
import { loadCustomRules } from "./src/stores/custom-rules.ts";
import { openLink } from "./src/stores/deep-link.ts";
import { notify } from "./src/stores/notice.ts";
import { loadAppPolicies } from "./src/stores/policies.ts";
import { restorePreferences } from "./src/stores/preferences.ts";
import { loadAutostart } from "./src/stores/settings.ts";
import { loadShortcuts } from "./src/stores/shortcuts.ts";
import { loadProfiles } from "./src/stores/subscriptions.ts";
import { startUpdates } from "./src/stores/update.ts";

// The Tauri shell's main window: its own title bar, the system's traffic lights over the sidebar on
// macOS, and buttons the header draws elsewhere. Sizes and first-frame options are in nsh.json.
const titleBar =
  platform.os === "macos"
    ? { style: "hidden" as const, height: 46, controlsOffset: { x: 16, y: 16 } }
    : { style: "hidden" as const, height: 52, controls: "app" as const };

async function start() {
  await restoreLocale();
  try {
    await restorePreferences();
    await loadNotificationPreference();
    await loadAppPolicies();
    await loadCustomRules();
    await loadServer();
    await followConnection();
    followSpeed();
    await loadProfiles();
    await restoreMode();
  } catch (error) {
    notify(String(error), "error");
  }
  startAnnouncing();
  // A link that launched the app, or came while it was starting, waits in the framework until now.
  UrlScheme.on("open", ({ url }) => openLink(url));
  // Beside the rest of startup: an old network service session can take a while to lapse.
  void recoverFromCrash();
  startRuleSetUpdates();
  void startUpdates().catch(error => notify(String(error), "error"));
  // Receiving and discovery run from launch; the transfer page reports why if they cannot.
  void startLan().catch(() => {});
  void loadAutostart();
  void loadShortcuts();
}

// The core stops and the system proxy is given back before the app goes.
Application.on("quitRequest", () => void quit());
Application.setQuitRequestOptions({ system: true });
// Closing the window hides it and keeps the connection, as the Tauri shell does; the tray, the
// Dock or a second launch brings it back.
Application.on("reopen", showWindow);
Application.on("secondInstance", showWindow);

// Outside the tree: reading and writing signals while rendering would rebuild it.
void start();

function App() {
  // The tray's menu and text follow the state they read.
  effect(() => Tray.set(trayOptions()));
  return (
    <>
      <Window
        id="main"
        title="ClashNova"
        titleBar={titleBar}
        closeOnPress={false}
        onClosePress={hideWindow}
        ref={(window: WindowRef) => setMainWindow(window)}
      >
        {Shell}
      </Window>
      <SpeedWindow />
    </>
  );
}

mount(() => <App />);
