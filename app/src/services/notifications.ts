// System notifications, for what happens while the window may be out of sight. The rules (one per
// event within three seconds, ask for permission once) are shared with the Tauri shell.
import { Notifications } from "nsh";
import { createNotificationCenter, type NoticeKind } from "../../../src/lib/notification-center.ts";
import { settings } from "../native.ts";

/** Neither shell has a switch for this on screen; a saved choice is still honoured. */
let enabled = true;
export async function loadNotificationPreference() {
  const saved = await settings.get("notifications").catch(() => null);
  if (typeof saved === "boolean") enabled = saved;
}

const center = createNotificationCenter(
  {
    permission: async () => (await Notifications.permission()) === "granted",
    request: () => Notifications.requestPermission(),
    send: async (title, body) => {
      await Notifications.show({ id: body, title, body });
    },
  },
  () => {},
  () => enabled
);

export const announceNative = (body: string, kind: NoticeKind, key = `${kind}:${body}`) =>
  void center.show({ body, kind, native: true, toast: false, key });

/** Asked for where the user has just done something that will notify them. */
export async function prepareNotifications() {
  if (enabled) await center.permission(true);
}
