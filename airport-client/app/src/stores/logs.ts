// The core's log and how a stored line reads in the current language; the client's own actions are
// kept in stores/activity.ts.
import { signal } from "nsh";
import { tx } from "../i18n.ts";
import { core } from "../native.ts";

export const coreLogs = signal<string[]>([]);
export const logsLoading = signal(false);
export const logsError = signal("");

// Lines are stored language-neutral: after the time and level comes a key or an encoded message.
const linePattern = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s+(?:\[[A-Z]+\]\s+)?)([\s\S]*)$/;

export function renderLogLine(line: string) {
  const parts = linePattern.exec(line);
  return parts ? parts[1] + tx(parts[2]) : tx(line);
}

export async function refreshLogs() {
  if (logsLoading()) return;
  logsLoading.set(true);
  try {
    const next = await core.log.read();
    const previous = coreLogs();
    // An unchanged log keeps its identity, so the page does not parse and sort it again.
    if (
      next.length !== previous.length ||
      next[next.length - 1] !== previous[previous.length - 1] ||
      next[0] !== previous[0]
    )
      coreLogs.set(next);
    logsError.set("");
  } catch (error) {
    logsError.set(error instanceof Error ? error.message : String(error));
  } finally {
    logsLoading.set(false);
  }
}
