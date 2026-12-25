// The host's `lan.*` calls and events (ios/App/LanBridge.swift over lan-ffi, which runs the
// desktop's lan-service crate). Nothing else calls them.
import { host } from "nsh";
import { AppError } from "../errors.ts";

export interface LanSettings {
  alias: string;
  discoverable: boolean;
  acceptIncoming: boolean;
  autoAccept: boolean;
  fingerprint: string;
  port: number;
}

export type DeviceType = "desktop" | "laptop" | "phone" | "tablet" | "server" | "tv" | "unknown";

export interface LanDevice {
  fingerprint: string;
  alias: string;
  address: string;
  port: number;
  deviceType: DeviceType | null;
  trusted: boolean;
}

export interface LanPeer {
  fingerprint: string;
  alias: string;
}

/** A row of a conversation: a text, or a file that was sent or received. */
export interface LanMessage {
  id: string;
  direction: "send" | "receive";
  fingerprint: string;
  alias: string;
  fileName: string;
  size: number;
  state: string;
  /** Seconds since the epoch. */
  finishedAt: number | null;
  savePath: string | null;
  text: string | null;
}

export interface LanTransfer {
  id: string;
  direction: "send" | "receive";
  fingerprint: string;
  fileName: string;
  size: number;
  state: "PENDING" | "WAITING_APPROVAL" | "TRANSFERRING" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
}

/** A request waiting for the user: files or a text, a pairing, or a pull of the subscriptions. */
export interface LanIncoming {
  id: string;
  alias: string;
  files: { name: string; size: number }[];
  text: string | null;
}

export interface LanRequest {
  id: string;
  alias: string;
}

export type LanEvent =
  | { event: "devices"; payload: LanDevice[] }
  | { event: "incoming"; payload: LanIncoming }
  | { event: "transfer"; payload: LanTransfer }
  | { event: "progress"; payload: { id: string; done: number; total: number } }
  | { event: "text"; payload: LanMessage }
  | { event: "pair"; payload: LanRequest }
  | { event: "sync"; payload: LanRequest };

export interface LanQr {
  ip: string;
  port: number;
  fingerprint: string;
  alias: string;
}

type Reply<T> = { ok: T } | { error: string; detail?: string };

/** Commands wait as long as the other device takes: a user there may have to answer. */
async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const reply = await host.call<Reply<T>>("lan.call", { cmd, ...args }, { timeout: 0 });
  if ("error" in reply) {
    console.warn("lan", cmd, reply.detail ?? reply.error);
    throw new AppError(reply.error);
  }
  return reply.ok;
}

export const lanHost = {
  onEvent: (listener: (event: LanEvent) => void) => host.on("lan.event", data => listener(data as LanEvent)),
  /** Starts the service and the system's discovery; answers with the settings. Once is enough. */
  start: () => call<LanSettings>("start"),
  devices: () => call<LanDevice[]>("devices"),
  trusted: () => call<LanPeer[]>("trusted"),
  setAlias: (alias: string) => call<LanSettings>("setAlias", { alias }),
  setDiscoverable: (on: boolean) => call<LanSettings>("setDiscoverable", { on }),
  setAcceptIncoming: (on: boolean) => call<LanSettings>("setAcceptIncoming", { on }),
  setAutoAccept: (on: boolean) => call<LanSettings>("setAutoAccept", { on }),
  addDevice: (address: string) => call<LanDevice>("addDevice", { address }),
  connectByQr: ({ ip, port, fingerprint }: { ip: string; port: number; fingerprint: string }) =>
    call<string>("connectByQr", { ip, port, fingerprint }),
  /** Probes this network's hosts for the usual port. */
  scan: () => call<null>("scan"),
  pair: (fingerprint: string) => call<null>("pair", { fingerprint }),
  respondPair: (id: string, accept: boolean) => call<null>("respondPair", { id, accept }),
  unpair: (fingerprint: string) => call<null>("unpair", { fingerprint }),
  respondIncoming: (id: string, accept: boolean) => call<null>("respondIncoming", { id, accept }),
  sendText: (fingerprint: string, text: string) => call<LanMessage>("sendText", { fingerprint, text }),
  sendFile: (fingerprint: string, path: string) => call<null>("sendFile", { fingerprint, path }),
  conversation: (fingerprint: string) => call<LanMessage[]>("conversation", { fingerprint }),
  remove: (id: string) => call<null>("remove", { id }),
  syncPull: (fingerprint: string) => call<string>("syncPull", { fingerprint }),
  respondSync: (id: string, accept: boolean, payload: string) =>
    call<null>("respondSync", { id, accept, payload }),
  myQr: () => call<LanQr | null>("myQr"),
  /** The path of a copy of the file the user picks, null when they cancel. */
  pickFile: () => host.call<string | null>("lan.pickFile", undefined, { timeout: 0 }),
};
