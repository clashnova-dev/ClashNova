// The log page's lines: the core's newest 500 and the nodes a subscription left out, in time order.
import { signal } from "nsh";
import type { LogEvent } from "../services/vpn.ts";

/** A log line, with sing-box's level: 0 panic, 2 error, 3 warn, 4 info, 6 trace. */
export interface LogEntry {
  id: number;
  level: number;
  message: string;
  receivedAt: number;
}

export const logs = signal<LogEntry[]>([]);

const maxCoreLines = 500;
const maxWarnings = 100;
let core: LogEntry[] = [];
const warnings: LogEntry[] = [];
let nextId = 1;

function publish() {
  logs.set(warnings.length ? [...core, ...warnings].sort((a, b) => a.receivedAt - b.receivedAt) : core);
}

export function addCoreLogs(event: LogEvent) {
  if (event.type !== "logs") return;
  const now = Date.now();
  const lines = event.entries
    .slice(-maxCoreLines)
    .map(entry => ({ id: nextId++, level: entry.level, message: entry.message, receivedAt: now }));
  core = [...(event.reset ? [] : core), ...lines].slice(-maxCoreLines);
  publish();
}

/** `_skippedNode`: names each node left out, never a link or what a subscription held. */
export function addSkippedNodes(skipped: [string, string][]) {
  if (!skipped.length) return;
  for (const [name, reason] of skipped) {
    const label = name.includes("://") ? "…" : name.replace(/[\r\n\t]/g, " ");
    if (warnings.length >= maxWarnings) warnings.shift();
    warnings.push({
      id: nextId++,
      level: 3,
      message: `Skipped proxy "${label.slice(0, 80)}": ${reason}`,
      receivedAt: Date.now(),
    });
  }
  publish();
}
