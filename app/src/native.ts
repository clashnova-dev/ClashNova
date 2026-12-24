// The only module that imports the native extension; pages reach the core through it. Its
// commands and events follow the Tauri shell's contract (src/bridge), so the domain APIs built on
// that contract serve both shells.
import { Clipboard, platform } from "nsh";
import { FileDialog } from "nsh/desktop";
import {
  Connection,
  Connections,
  Desktop,
  LanTransfer,
  Network,
  Probe,
  Profile,
  Rules,
  Settings,
  Subscriptions,
  Updates,
} from "clashnova-native";
import { createConnectionApi } from "../../src/bridge/api/connection.api.ts";
import { createLanApi } from "../../src/bridge/api/lan.api.ts";
import { createProbeApi } from "../../src/bridge/api/probe.api.ts";
import { createLogApi } from "../../src/bridge/api/log.api.ts";
import { createNetworkApi } from "../../src/bridge/api/network.api.ts";
import { createProfileApi } from "../../src/bridge/api/profile.api.ts";
import type { CommandArgs, CommandName, CommandResult, InvokeArgs } from "../../src/bridge/contracts/commands.ts";
import type { EventName, EventPayload } from "../../src/bridge/contracts/events.ts";
import type { Transport, Unlisten } from "../../src/bridge/transport/transport.ts";
import type { TunStatus } from "../../src/types/tun.ts";
import type { TrafficSnapshot } from "../../src/lib/traffic-window.ts";
import type { ExitInfo } from "../../src/lib/exit-info-cache.ts";
import type { ConnectionRow } from "../../src/lib/connection-details.ts";
import type { RepairObservation } from "../../src/lib/network-repair.ts";
import type { PrivacyEvidence } from "../../src/lib/privacy-check.ts";
import type { ServiceResult } from "../../src/lib/quality-services.ts";
import type { SubscriptionBackend } from "./services/normalize-content.ts";

// A native failure is a message key. The shared libraries take it the way Tauri's `invoke` rejects,
// as the string itself, and compare against it (the subscription pre-check isolates a bad node only
// on "native.configInvalid"), while NSH wraps it in an Error.
async function call<T>(result: Promise<T>): Promise<T> {
  try {
    return await result;
  } catch (error) {
    throw error instanceof Error ? error.message : error;
  }
}

/** A structured result, which arrives as the JSON the Tauri shell's command would return. */
const json = async <T>(result: Promise<string>): Promise<T> => JSON.parse(await call(result)) as T;

type Handlers = { [C in CommandName]?: (args: CommandArgs<C>) => Promise<CommandResult<C>> };

// A speed test reports through the call that runs it; the shared API listens for events.
type SpeedProgress = { mbps: number; bytes: number };
const speedListeners = {
  "probe://speed": new Set<(progress: SpeedProgress) => void>(),
  "probe://speed-up": new Set<(progress: SpeedProgress) => void>(),
};
const report = (event: keyof typeof speedListeners) => (progress: SpeedProgress) =>
  speedListeners[event].forEach(listener => listener(progress));

/** The path of a `file:` URL, as the clipboard names copied files. */
function filePath(url: string) {
  const { host, pathname } = new URL(url);
  const path = decodeURIComponent(pathname);
  if (platform.os !== "windows") return path;
  return host ? `\\\\${host}${path}`.replace(/\//g, "\\") : path.replace(/^\//, "");
}

const lanCommands: Handlers = {
  lan_get_local_device: () => json(LanTransfer.localDevice()),
  lan_add_manual_device: ({ addr }) => json(LanTransfer.addManualDevice(addr)),
  lan_get_settings: () => json(LanTransfer.settings()),
  lan_update_settings: ({ settings }) => json(LanTransfer.updateSettings(JSON.stringify(settings))),
  lan_refresh_devices: () => call(LanTransfer.refreshDevices()),
  lan_scan_subnet: () => call(LanTransfer.scanSubnet()),
  lan_list_transfers: () => json(LanTransfer.transfers()),
  lan_send_files: ({ fingerprint, paths }) => json(LanTransfer.sendFiles(fingerprint, paths)),
  lan_send_text: ({ fingerprint, text }) => json(LanTransfer.sendText(fingerprint, text)),
  lan_respond_incoming: ({ task, accept, dir }) => call(LanTransfer.respondIncoming(task, accept, dir)),
  lan_pair: ({ fingerprint }) => call(LanTransfer.pair(fingerprint)),
  lan_respond_pair: ({ request, accept }) => call(LanTransfer.respondPair(request, accept)),
  lan_sync_pull: ({ fingerprint }) => call(LanTransfer.syncPull(fingerprint)),
  lan_respond_sync: ({ request, accept, payload }) => call(LanTransfer.respondSync(request, accept, payload)),
  lan_list_trusted: () => json(LanTransfer.trusted()),
  lan_unpair: ({ fingerprint }) => call(LanTransfer.unpair(fingerprint)),
  lan_get_conversation: ({ fingerprint }) => json(LanTransfer.conversation(fingerprint)),
  lan_open_path: ({ path }) => call(LanTransfer.open(path)),
  lan_reveal_path: ({ path }) => call(LanTransfer.reveal(path)),
  lan_delete_file: ({ id }) => call(LanTransfer.delete(id)),
  lan_copy_file_to_clipboard: ({ path }) => call(LanTransfer.copyFile(path)),
  lan_clipboard_files: async () => (await Clipboard.readFiles()).map(filePath),
  lan_pause_transfer: ({ task }) => call(LanTransfer.pause(task)),
  lan_resume_transfer: ({ task }) => call(LanTransfer.resume(task)),
  lan_cancel_transfer: ({ task }) => call(LanTransfer.cancel(task)),
  lan_get_history: () => json(LanTransfer.history()),
  lan_clear_history: () => call(LanTransfer.clearHistory()),
  lan_start: () => call(LanTransfer.start()),
  lan_stop: () => call(LanTransfer.stop()),
  lan_pick_files: () => FileDialog.openFiles(),
  lan_pick_save_directory: async () => {
    const { defaultSaveDir } = await json<{ defaultSaveDir: string }>(LanTransfer.settings());
    const folder = await FileDialog.openFolder({ directory: defaultSaveDir });
    return folder === null ? null : call(LanTransfer.setSaveDirectory(folder));
  },
};

const commands: Handlers = {
  ...lanCommands,
  connection_state: () => json(Connection.state()),
  connect: ({ mode }) => json(Connection.connect(mode)),
  disconnect: () => json(Connection.disconnect()),
  set_connection_mode: ({ mode, config }) => call(Connection.setMode(mode, config)),
  select_node: ({ tag, selector }) => call(Connection.selectNode(tag, selector)),
  save_profile: ({ config }) => call(Profile.save(config)),
  mirror_profile: ({ config }) => call(Profile.mirror(config)),
  clear_profile: () => call(Profile.clear()),
  set_application_policy: ({ app, policy }) => json(Connections.setPolicy(app, policy)),
  load_network_settings: () => json(Network.settings()),
  save_network_settings: ({ settings }) => json(Network.saveSettings(JSON.stringify(settings))),
  inspect_proxy_port: () => json(Network.inspectPort()),
  release_proxy_port: ({ token }) => call(Network.releasePort(token)),
  proxy_diagnostics: () => call(Network.proxyDiagnostics()),
  flush_dns_cache: () => call(Network.flushDns()),
  read_logs: () => call(Connection.readLogs()),
  validate_subscription: ({ config }) => call(Subscriptions.validate(config)),
  begin_probe: ({ config, tags }) => call(Probe.begin(config, tags)),
  probe_delay: ({ session, tag }) => json(Probe.delay(session, tag)),
  end_probe: ({ session }) => call(Probe.end(session)),
  probe_unlock: ({ session, tag, services }) => json(Probe.unlock(session, tag, services)),
  probe_speed: ({ session, tag }) => json(Probe.speed(session, tag, report("probe://speed"))),
  probe_speed_up: ({ session, tag }) => json(Probe.speedUp(session, tag, report("probe://speed-up"))),
};

const transport: Transport = {
  kind: "nsh",
  invoke<C extends CommandName>(command: C, ...args: InvokeArgs<C>): Promise<CommandResult<C>> {
    const handler = commands[command] as ((args: CommandArgs<C>) => Promise<CommandResult<C>>) | undefined;
    if (!handler) return Promise.reject("nsh.notMigrated");
    return handler(args[0] as CommandArgs<C>);
  },
  listen<E extends EventName>(event: E, handler: (payload: EventPayload<E>) => void): Promise<Unlisten> {
    if (event === "connection://state")
      return Connection.onState(snapshot => handler(JSON.parse(snapshot) as EventPayload<E>));
    if (event === "connection://progress")
      return Connection.onProgress(progress => handler(progress as unknown as EventPayload<E>));
    if (event.startsWith("lan://"))
      return LanTransfer.on(event, payload => handler(JSON.parse(payload) as EventPayload<E>));
    if (event === "probe://speed" || event === "probe://speed-up") {
      const listeners = speedListeners[event as keyof typeof speedListeners];
      const listener = handler as (progress: SpeedProgress) => void;
      listeners.add(listener);
      return Promise.resolve(() => void listeners.delete(listener));
    }
    return Promise.reject("nsh.notMigrated");
  },
};

export const core = {
  connection: createConnectionApi(transport),
  lan: createLanApi(transport),
  profile: createProfileApi(transport),
  network: createNetworkApi(transport),
  log: createLogApi(transport),
  probe: createProbeApi(transport),
};

/** What only this shell names differently, or has no domain API for yet. */
export const system = {
  /** Restores a crash's leftovers and starts watching the core. */
  start: () => call(Connection.start()),
  /** Stops the core and gives the network back; for quitting. */
  shutdown: () => call(Connection.shutdown()),
  /** Whether a crash left a connection to restore; true at most once. */
  takeCrashRecovery: () => call(Connection.takeCrashRecovery()),
  traffic: () => json<TrafficSnapshot>(Connection.traffic()),
  watchConnections: (kind: "summary" | "details", on: boolean, ticket: number) =>
    call(Connection.watch(kind, on, ticket)),
  autoSelection: () =>
    json<{ tag: string; delay?: number | null; delays?: Record<string, number> } | null>(Connection.autoSelection()),
  exitInfo: (viaProxy: boolean) => json<ExitInfo>(Network.exitInfo(viaProxy)),
  tunStatus: () => json<TunStatus>(Network.tunStatus()),
  installTun: () => json<TunStatus>(Network.installTun()),
  uninstallTun: () => json<TunStatus>(Network.uninstallTun()),
  /** What a STUN server sees this computer's UDP come from. */
  stun: () => json<{ kind: "off" | "none" | "timeout" | "addresses"; ips: string[] }>(Network.stun()),
  /** The addresses other devices on the network reach this computer by. */
  lanAddresses: () => json<{ interface: string; ip: string }[]>(Network.lanAddresses()),
  /** Removes the login entry of the Tauri shell; whether there was one. */
  removeLegacyAutostart: () => call(Desktop.removeLegacyAutostart()),
  /** Puts the window titled `title` back above the Windows taskbar. */
  raiseWindow: (title: string) => call(Desktop.raiseWindow(title)),
  /** The account server this build was given, or empty. */
  serverAddress: () => call(Desktop.serverAddress()),
  logDirectory: () => call(Desktop.logDirectory()),
  openLogDirectory: () => call(Desktop.openLogDirectory()),
  /** What the connectivity and privacy checks observed. */
  networkCheck: () => json<NetworkObservations>(Network.check()),
  /** The up and down rates, as the tray shows them, each time they change. */
  onSpeed: (listener: (label: string) => void) => Connection.onSpeed(listener),
};

/** `NetworkCheck` of nova-core's network_info. */
export type NetworkObservations = RepairObservation & PrivacyEvidence & { localOk: boolean; dnsOk: boolean };

/** The keyboard shortcuts file, shared with the Tauri shell. `error` says why the defaults stand
 * in for what was saved. */
export type ShortcutConfig = {
  enabled: boolean;
  showWindow: string;
  toggleConnection: string;
  toggleRoute: string;
};
export const shortcuts = {
  load: () => json<{ config: ShortcutConfig; error: string | null }>(Desktop.shortcuts()),
  check: (config: ShortcutConfig) => call(Desktop.checkShortcuts(JSON.stringify(config))),
  save: (config: ShortcutConfig) => call(Desktop.saveShortcuts(JSON.stringify(config))),
};

/** What the core reports about its connections (`Snapshot` of nova-core's connections). */
export type ConnectionList = {
  session: number;
  running: boolean;
  error?: string | null;
  uploadTotal: number;
  downloadTotal: number;
  active: ConnectionRow[];
  closed: ConnectionRow[];
};

/** The live connections and the programs behind them. */
export const connections = {
  list: () => json<ConnectionList>(Connections.list()),
  /** Closes one connection, or all of them without an `id`, of the session the list showed. */
  close: (session: number, id: string | null) => call(Connections.close(session, id)),
  /** The program's icon as a data URL, `null` where there is none. */
  icon: (app: string) => call(Connections.icon(app)),
};

/** In-app updates. A failure is a message key or the updater's own sentence. */
export const updates = {
  /** `null` when this is the newest version. */
  check: (endpoint: string, downloadBase: string, viaProxy: boolean) =>
    json<{ version: string; notes: string } | null>(Updates.check(endpoint, downloadBase, viaProxy)),
  /** Downloads and verifies what `check` offered. */
  download: (onProgress: (progress: { received: number; total?: number | null }) => void) =>
    call(Updates.download(onProgress)),
  /** Replaces the app; it takes effect at the next start. */
  install: () => call(Updates.install()),
};

/** The client's preference file, shared with the Tauri shell's format. */
export const settings = {
  get: (key: string) => json<unknown>(Settings.get(key)),
  set: (key: string, value: unknown) => call(Settings.set(key, JSON.stringify(value))),
};

/** What a rule set holds, read and checked natively. `text` sources are still to be converted. */
export type ImportedRules = {
  source: string;
  size: number;
  digest: string;
  rules?: Record<string, unknown>[];
  text?: string;
};

/** Rule sets the user imports: from an address, or from a file already read. */
export const ruleSources = {
  fromUrl: (url: string, viaProxy: boolean) => json<ImportedRules>(Rules.import(url, viaProxy)),
  fromFile: (name: string, bytes: Uint8Array) => json<ImportedRules>(Rules.import(null, false, name, bytes)),
};

export const subscriptions: SubscriptionBackend = {
  load: () => call(Subscriptions.load()),
  save: data => call(Subscriptions.save(data)),
  fetch: async url => {
    const download = await call(Subscriptions.fetch(url));
    return { raw: download.raw, userinfo: download.userinfo ?? null };
  },
  convert: raw => call(Subscriptions.convert(raw)),
  validate: config => call(Subscriptions.validate(config)),
  provider: (request, force) =>
    call(
      Subscriptions.provider(request.url, {
        headers: request.headers,
        maxAge: request.interval,
        force,
        format: request.format,
        behavior: request.behavior,
        sizeLimit: request.sizeLimit,
      })
    ),
};
