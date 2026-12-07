// The LAN domain API: discovering and pairing devices, transferring files and text, controlling a
// transfer, the history, cross-device config sync and the events that go with them.
// Of those events only transfer progress is frequent, and it is throttled; the device list, an
// incoming request, pairing, sync and text all matter and every one is delivered.

import { listenThrottled, type Transport, type Unlisten } from "../transport/transport";
import type {
  LanLocalDevice,
  LanDiscoveredDevice,
  LanSettings,
  LanTransferTask,
  LanHistoryEntry,
  LanTrustedDevice,
  LanIncomingRequest,
  LanProgress,
  LanPairRequest,
} from "../generated/bindings";

/** The throttle window for LAN transfer progress, in milliseconds. */
const LAN_PROGRESS_INTERVAL = 200;

export interface LanApi {
  getLocalDevice(): Promise<LanLocalDevice>;
  addManualDevice(addr: string): Promise<LanDiscoveredDevice>;
  getSettings(): Promise<LanSettings>;
  updateSettings(settings: LanSettings): Promise<LanSettings>;
  refreshDevices(): Promise<void>;
  scanSubnet(): Promise<void>;
  listTransfers(): Promise<LanTransferTask[]>;
  sendFiles(fingerprint: string, paths: string[]): Promise<string[]>;
  sendText(fingerprint: string, text: string): Promise<LanHistoryEntry>;
  respondIncoming(taskId: string, accept: boolean, saveDir: string | null): Promise<void>;
  pair(fingerprint: string): Promise<void>;
  respondPair(requestId: string, accept: boolean): Promise<void>;
  /** Pulls a config sync from a device: once the peer confirms, its config payload comes back as
   * an opaque JSON string. */
  syncPull(fingerprint: string): Promise<string>;
  /** Answers a config-pull request we received; accepting passes this machine's config payload
   * back. */
  respondSync(requestId: string, accept: boolean, payload: string): Promise<void>;
  listTrusted(): Promise<LanTrustedDevice[]>;
  unpair(fingerprint: string): Promise<void>;
  getConversation(fingerprint: string): Promise<LanHistoryEntry[]>;
  openPath(path: string): Promise<void>;
  revealPath(path: string): Promise<void>;
  deleteFile(id: string, path: string | null): Promise<void>;
  copyFileToClipboard(path: string): Promise<void>;
  clipboardFiles(): Promise<string[]>;
  pauseTransfer(taskId: string): Promise<void>;
  resumeTransfer(taskId: string): Promise<void>;
  cancelTransfer(taskId: string): Promise<void>;
  getHistory(): Promise<LanHistoryEntry[]>;
  clearHistory(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  pickFiles(): Promise<string[]>;
  pickSaveDirectory(): Promise<string | null>;
  onText(cb: (message: LanHistoryEntry) => void): Promise<Unlisten>;
  onDevices(cb: (devices: LanDiscoveredDevice[]) => void): Promise<Unlisten>;
  onIncoming(cb: (req: LanIncomingRequest) => void): Promise<Unlisten>;
  onTransfer(cb: (task: LanTransferTask) => void): Promise<Unlisten>;
  /** Transfer progress. Throttled, with the last frame always delivered. */
  onProgress(cb: (progress: LanProgress) => void): Promise<Unlisten>;
  onPair(cb: (req: LanPairRequest) => void): Promise<Unlisten>;
  onSync(cb: (req: LanPairRequest) => void): Promise<Unlisten>;
}

export function createLanApi(transport: Transport): LanApi {
  return {
    getLocalDevice: () => transport.invoke("lan_get_local_device"),
    addManualDevice: addr => transport.invoke("lan_add_manual_device", { addr }),
    getSettings: () => transport.invoke("lan_get_settings"),
    updateSettings: settings => transport.invoke("lan_update_settings", { settings }),
    refreshDevices: () => transport.invoke("lan_refresh_devices"),
    scanSubnet: () => transport.invoke("lan_scan_subnet"),
    listTransfers: () => transport.invoke("lan_list_transfers"),
    sendFiles: (fingerprint, paths) => transport.invoke("lan_send_files", { fingerprint, paths }),
    sendText: (fingerprint, text) => transport.invoke("lan_send_text", { fingerprint, text }),
    respondIncoming: (taskId, accept, saveDir) =>
      transport.invoke("lan_respond_incoming", { task: taskId, accept, dir: saveDir }),
    pair: fingerprint => transport.invoke("lan_pair", { fingerprint }),
    respondPair: (requestId, accept) => transport.invoke("lan_respond_pair", { request: requestId, accept }),
    syncPull: fingerprint => transport.invoke("lan_sync_pull", { fingerprint }),
    respondSync: (requestId, accept, payload) =>
      transport.invoke("lan_respond_sync", { request: requestId, accept, payload }),
    listTrusted: () => transport.invoke("lan_list_trusted"),
    unpair: fingerprint => transport.invoke("lan_unpair", { fingerprint }),
    getConversation: fingerprint => transport.invoke("lan_get_conversation", { fingerprint }),
    openPath: path => transport.invoke("lan_open_path", { path }),
    revealPath: path => transport.invoke("lan_reveal_path", { path }),
    deleteFile: (id, path) => transport.invoke("lan_delete_file", { id, path }),
    copyFileToClipboard: path => transport.invoke("lan_copy_file_to_clipboard", { path }),
    clipboardFiles: () => transport.invoke("lan_clipboard_files"),
    pauseTransfer: taskId => transport.invoke("lan_pause_transfer", { task: taskId }),
    resumeTransfer: taskId => transport.invoke("lan_resume_transfer", { task: taskId }),
    cancelTransfer: taskId => transport.invoke("lan_cancel_transfer", { task: taskId }),
    getHistory: () => transport.invoke("lan_get_history"),
    clearHistory: () => transport.invoke("lan_clear_history"),
    start: () => transport.invoke("lan_start"),
    stop: () => transport.invoke("lan_stop"),
    pickFiles: () => transport.invoke("lan_pick_files"),
    pickSaveDirectory: () => transport.invoke("lan_pick_save_directory"),
    onText: cb => transport.listen("lan://text", cb),
    onDevices: cb => transport.listen("lan://devices", cb),
    onIncoming: cb => transport.listen("lan://incoming", cb),
    onTransfer: cb => transport.listen("lan://transfer", cb),
    onProgress: cb => listenThrottled(transport, "lan://progress", LAN_PROGRESS_INTERVAL, cb),
    onPair: cb => transport.listen("lan://pair", cb),
    onSync: cb => transport.listen("lan://sync", cb),
  };
}
