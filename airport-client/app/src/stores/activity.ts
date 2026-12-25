// What the client itself did, in the line format of src/stores/logs.ts; the logs page shows these
// beside the core's own log.
import { signal } from "nsh";
import { encode, type Text } from "../../../src/i18n/index.ts";

export const activity = signal<string[]>([]);

const pad = (value: number) => String(value).padStart(2, "0");
const stamp = (now: Date) =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
  `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

export function addActivity(text: Text, level: "INFO" | "WARN" = "INFO") {
  const value = encode(text);
  const line = value.length > 4096 ? "native.logEntryTooLong" : value;
  activity.set([...activity().slice(-99), `${stamp(new Date())}  [${level}] ${line}`]);
  // Kept in the app's log file too, as the original does: the framework writes console lines there.
  if (line === value) (level === "WARN" ? console.warn : console.info)(line);
}
