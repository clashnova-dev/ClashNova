// The one toast at the bottom right (components/NotificationHost.vue).
import { signal } from "nsh";
import type { Text } from "../../../src/i18n/index.ts";

export type Notice = { body: Text; kind: "info" | "success" | "error" };

export const notice = signal<Notice | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

export function dismiss() {
  clearTimeout(timer);
  notice.set(null);
}

// As in lib/notification-center.ts: the same notice within three seconds is the same event.
const recent = new Map<string, number>();

export function notify(body: Text, kind: Notice["kind"] = "info") {
  const id = `${kind}:${JSON.stringify(body)}`;
  const now = Date.now();
  if (now - (recent.get(id) ?? -Infinity) < 3000) return;
  for (const [key, time] of recent) if (now - time >= 3000) recent.delete(key);
  recent.set(id, now);
  clearTimeout(timer);
  notice.set({ body, kind });
  timer = setTimeout(dismiss, kind === "error" ? 8000 : 5000);
}
