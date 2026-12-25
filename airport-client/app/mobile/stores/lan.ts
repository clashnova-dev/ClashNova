// The state of LanService (lib/core/lan/lan_service.dart) as the screens see it. The service itself
// runs in the host (services/lan.ts).
import { cleanup, signal, Storage, untracked, type Signal } from "nsh";
import {
  lanHost,
  type LanDevice,
  type LanEvent,
  type LanIncoming,
  type LanMessage,
  type LanPeer,
  type LanRequest,
  type LanSettings,
  type LanTransfer,
} from "../services/lan.ts";

export interface LiveTransfer extends LanTransfer {
  done: number;
}

export const lanSettings = signal<LanSettings | null>(null);
export const lanDevices = signal<LanDevice[]>([]);
export const lanTrusted = signal<LanPeer[]>([]);
/** Files and texts moving now, by task id. */
export const lanLive = signal<Record<string, LiveTransfer>>({});
/** Requests waiting for an answer, oldest first. */
export const pairRequests = signal<LanRequest[]>([]);
export const incomingRequests = signal<LanIncoming[]>([]);
export const syncRequests = signal<LanRequest[]>([]);
/** Counts the changes to what conversations hold, so an open one reads again. */
export const lanRevision = signal(0);
/** How many LAN device lists are up: pairing and transfer requests ask only while one is, as the
 * Flutter page has it. */
export const lanScreens = signal(0);

// The crate records no text that failed to go; the Flutter app keeps it, to be sent again.
const failedKey = "lan.failedTexts";
const failedTexts = signal<LanMessage[]>([]);

let starting: Promise<void> | null = null;
let listening = false;

function changed() {
  lanRevision.set(lanRevision() + 1);
}

/** Call from a LAN device list, to count it while it is up. */
export function trackLanScreen() {
  lanScreens.set(untracked(lanScreens) + 1);
  cleanup(() => lanScreens.set(untracked(lanScreens) - 1));
}

/** Queues a request until the service gives up on it, which it answers as a refusal. */
function ask<T extends { id: string }>(queue: Signal<T[]>, request: T, seconds: number) {
  queue.set([...queue(), request]);
  setTimeout(() => queue.set(queue().filter(other => other.id !== request.id)), seconds * 1000);
}

/** `TrustStore` changes come with other events, so the list is read again after them. */
export async function loadTrusted() {
  lanTrusted.set(await lanHost.trusted());
}

function handle(event: LanEvent) {
  switch (event.event) {
    case "devices":
      lanDevices.set(event.payload);
      break;
    case "pair":
      ask(pairRequests, event.payload, 30);
      break;
    case "incoming":
      ask(incomingRequests, event.payload, 120);
      break;
    case "sync":
      ask(syncRequests, event.payload, 30);
      break;
    case "transfer": {
      const task = event.payload;
      const { [task.id]: before, ...others } = lanLive();
      if (task.state === "COMPLETED" || task.state === "FAILED" || task.state === "CANCELED") {
        lanLive.set(others);
        changed();
      } else {
        lanLive.set({ ...others, [task.id]: { ...task, done: before?.done ?? 0 } });
      }
      // Accepting a device that was not paired records it.
      void loadTrusted();
      break;
    }
    case "progress": {
      const task = lanLive()[event.payload.id];
      if (task) lanLive.set({ ...lanLive(), [task.id]: { ...task, done: event.payload.done } });
      break;
    }
    case "text":
      changed();
      void loadTrusted();
      break;
  }
}

async function start() {
  const saved = await Storage.getItem(failedKey);
  if (saved) failedTexts.set(JSON.parse(saved) as LanMessage[]);
  if (!listening) {
    lanHost.onEvent(handle);
    listening = true;
  }
  lanSettings.set(await lanHost.start());
  lanDevices.set(await lanHost.devices());
  await loadTrusted();
}

/** `AppState.ensureLan`: the service starts the first time a screen needs it and stays up. */
export function ensureLan(): Promise<void> {
  starting ??= start().catch(error => {
    starting = null;
    throw error;
  });
  return starting;
}

function saveFailed(list: LanMessage[]) {
  failedTexts.set(list);
  void Storage.setItem(failedKey, JSON.stringify(list));
}

/** Text and files with one device, oldest first. */
export async function conversation(fingerprint: string): Promise<LanMessage[]> {
  const rows = await lanHost.conversation(fingerprint);
  const failed = failedTexts().filter(message => message.fingerprint === fingerprint);
  return [...rows, ...failed].sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
}

export async function sendText(fingerprint: string, text: string) {
  try {
    await lanHost.sendText(fingerprint, text);
  } catch {
    const id = `failed-${Date.now()}-${failedTexts().length}`;
    const finishedAt = Math.floor(Date.now() / 1000);
    saveFailed([
      ...failedTexts(),
      {
        id,
        direction: "send",
        fingerprint,
        alias: "",
        fileName: "",
        size: text.length,
        state: "FAILED",
        finishedAt,
        savePath: null,
        text,
      },
    ]);
  }
  changed();
}

export async function sendFile(fingerprint: string, path: string) {
  try {
    await lanHost.sendFile(fingerprint, path);
  } finally {
    changed();
  }
}

/** `LanService.resend`: the failed entry goes and the same thing is sent again. */
export async function resend(message: LanMessage) {
  if (message.text !== null) {
    saveFailed(failedTexts().filter(other => other.id !== message.id));
    changed();
    await sendText(message.fingerprint, message.text);
  } else if (message.savePath !== null) {
    await lanHost.remove(message.id);
    changed();
    await sendFile(message.fingerprint, message.savePath);
  }
}

export async function pairWith(fingerprint: string) {
  await lanHost.pair(fingerprint);
  await loadTrusted();
}

export async function unpair(fingerprint: string) {
  await lanHost.unpair(fingerprint);
  await loadTrusted();
}

export async function connectByQr(code: { ip: string; port: number; fingerprint: string }): Promise<string> {
  const fingerprint = await lanHost.connectByQr(code);
  await loadTrusted();
  return fingerprint;
}

/** Answers the oldest pairing request. A request the other side gave up on just goes. */
export async function answerPair(accept: boolean) {
  const [request, ...rest] = pairRequests();
  if (!request) return;
  pairRequests.set(rest);
  await lanHost.respondPair(request.id, accept).catch(() => {});
  await loadTrusted();
}

export async function answerIncoming(accept: boolean) {
  const [request, ...rest] = incomingRequests();
  if (!request) return;
  incomingRequests.set(rest);
  await lanHost.respondIncoming(request.id, accept).catch(() => {});
}

export async function answerSync(accept: boolean, payload: () => string) {
  const [request, ...rest] = syncRequests();
  if (!request) return;
  syncRequests.set(rest);
  await lanHost.respondSync(request.id, accept, accept ? payload() : "").catch(() => {});
}

export async function applySettings(change: Promise<LanSettings>) {
  lanSettings.set(await change);
}
