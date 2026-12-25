// The state the Flutter AppState holds, as signals.
import { computed, setColorScheme, signal, Storage } from "nsh";
import { restoreLanguage, t } from "../i18n.ts";

export type Phase = "idle" | "preparing" | "connecting" | "connected" | "reconnecting" | "disconnecting" | "failed";

export type RouteMode = "Rule" | "Global";
export const routeModes: RouteMode[] = ["Rule", "Global"];

export type ThemeChoice = "system" | "light" | "dark";

export const phase = signal<Phase>("idle");
/** The line under the status while not connected: a string key and its values, or a line already
 * worded (an error). */
export const notice = signal<{ key: string; values?: Record<string, string | number> } | { text: string }>({
  key: "msg.addSubToStart",
});
export const busy = signal(false);
/** The host's core answered, so configs can be checked and the tunnel started. */
export const coreReady = signal(false);
export const mode = signal<RouteMode>("Rule");
export const theme = signal<ThemeChoice>("system");

export const activeConnectionCount = signal(0);
export const uptimeSeconds = signal(0);
export const speed = signal({ up: 0, down: 0 });

export const connected = computed(() => phase() === "connected");
export const connecting = computed(() => {
  const now = phase();
  return now === "connecting" || now === "preparing" || now === "reconnecting";
});

export function setMode(next: RouteMode) {
  mode.set(next);
  void Storage.setItem("preferredMode", next);
}

export function setTheme(next: ThemeChoice) {
  theme.set(next);
  setColorScheme(next);
  void Storage.setItem("themeMode", next);
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value.toFixed(0)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function noticeText(): string {
  const now = notice();
  return "text" in now ? now.text : t(now.key, now.values);
}

export async function restore() {
  await restoreLanguage();
  const [savedMode, savedTheme] = await Promise.all([Storage.getItem("preferredMode"), Storage.getItem("themeMode")]);
  if (savedMode === "Rule" || savedMode === "Global") mode.set(savedMode);
  if (savedTheme === "light" || savedTheme === "dark") {
    theme.set(savedTheme);
    setColorScheme(savedTheme);
  }
}
