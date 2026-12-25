// The LAN transfer page's state and actions (the script of pages/lan/index.vue). The page is not
// kept alive: all of this goes with it, and events are only followed while it is on screen.
import { batch, cleanup, Clipboard, computed, effect, signal, untracked } from "nsh";
import {
  MAX_TEXT_BYTES,
  type LanDeviceType,
  type LanDiscoveredDevice,
  type LanHistoryEntry,
  type LanIncomingRequest,
  type LanLocalDevice,
  type LanPairRequest,
  type LanProgress,
  type LanSettings,
  type LanTransferStateName,
  type LanTransferTask,
  type LanTrustedDevice,
} from "../../../src/lib/lan-transfer.ts";
import { locale, t } from "../i18n.ts";
import { core } from "../native.ts";
import { confirm } from "../stores/confirmation.ts";
import { notify } from "../stores/notice.ts";

export type ChatItem = LanHistoryEntry & {
  /** A transfer still under way. */
  live?: boolean;
  /** The time shown above it, where it starts a new stretch of the conversation. */
  time: string;
};

export type Peer = {
  fingerprint: string;
  alias: string;
  deviceType: LanDeviceType | null;
  online: boolean;
  address?: string;
};

/** A transfer in one of these has ended: it leaves the live list for the history. */
const TERMINAL = new Set<LanTransferStateName>(["COMPLETED", "FAILED", "CANCELED"]);
/** How long a pairing request waits before it is refused, as long as the backend waits. */
const PAIR_WINDOW = 30_000;

export function fileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit && value < 10 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
}

/** Today only the time; then "yesterday", the weekday within a week, else month and day. */
function friendlyTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  const language = locale();
  const time = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const age = Math.round((day(new Date()) - day(date)) / 86_400_000);
  if (age <= 0) return time;
  if (age === 1) return `${t("lan.yesterday")} ${time}`;
  const options: Intl.DateTimeFormatOptions = age < 7 ? { weekday: "short" } : { month: "numeric", day: "numeric" };
  return `${new Intl.DateTimeFormat(language, options).format(date)} ${time}`;
}

const showError = (error: unknown) => notify(error instanceof Error ? error.message : String(error), "error");

export function useLan(
  /** Brings the newest message into view. */
  toEnd: () => void
) {
  const lan = core.lan;
  const localDevice = signal<LanLocalDevice | null>(null);
  const settings = signal<LanSettings | null>(null);
  const devices = signal<LanDiscoveredDevice[]>([]);
  const trusted = signal<LanTrustedDevice[]>([]);
  const selected = signal("");
  const messages = signal<LanHistoryEntry[]>([]);
  const liveTasks = signal<LanTransferTask[]>([]);
  const progress = signal<Record<string, LanProgress>>({});
  const draft = signal("");
  const busy = signal(true);
  const ready = signal(false);
  const sending = signal(false);
  const pairingFp = signal("");
  const responding = signal(false);
  const pairRequest = signal<LanPairRequest | null>(null);
  const incoming = signal<LanIncomingRequest | null>(null);
  // Requests that arrive while one is being asked about wait their turn.
  const pairQueue: LanPairRequest[] = [];
  const incomingQueue: LanIncomingRequest[] = [];

  let disposed = false;
  let unlisten: Array<() => void> = [];
  const stopListening = () => {
    unlisten.forEach(stop => stop());
    unlisten = [];
  };
  cleanup(() => {
    disposed = true;
    stopListening();
  });

  /** The trusted devices, with the address and presence of the ones in sight. */
  const paired = computed<Peer[]>(() =>
    trusted().map(row => {
      const device = devices().find(item => item.fingerprint === row.fingerprint);
      return {
        fingerprint: row.fingerprint,
        alias: device?.alias || row.alias,
        deviceType: device?.deviceType ?? null,
        online: !!device,
        address: device?.address,
      };
    })
  );
  const nearby = computed(() =>
    devices().filter(device => !device.trusted && !trusted().some(row => row.fingerprint === device.fingerprint))
  );
  const peer = computed<Peer | null>(() => {
    const fingerprint = selected();
    if (!fingerprint) return null;
    const device = devices().find(item => item.fingerprint === fingerprint);
    const row = trusted().find(item => item.fingerprint === fingerprint);
    if (!device && !row) return null;
    return {
      fingerprint,
      alias: device?.alias || row?.alias || fingerprint,
      deviceType: device?.deviceType ?? null,
      online: !!device,
      address: device?.address,
    };
  });

  /** The history, then the transfers under way; a time heads each stretch five minutes apart. */
  const timeline = computed<ChatItem[]>(() => {
    const live = liveTasks()
      .filter(task => task.peerFingerprint === selected())
      .map(task => ({ ...task, finishedAt: null, savePath: task.savePath ?? null, text: null, live: true }));
    const items: Array<Omit<ChatItem, "time">> = [...messages(), ...live];
    return items.map((item, index) => {
      const previous = items[index - 1];
      const shown = !!item.finishedAt && (!previous?.finishedAt || item.finishedAt - previous.finishedAt >= 300);
      return { ...item, time: shown ? friendlyTime(item.finishedAt!) : "" };
    });
  });

  function transferProgress(item: ChatItem) {
    const sample = progress()[item.id];
    const completed = item.state === "COMPLETED";
    const total = Math.max(0, sample?.bytesTotal ?? item.size);
    const done = completed ? total : Math.min(total, Math.max(0, sample?.bytesDone ?? 0));
    const percent = total ? Math.min(100, Math.floor((done / total) * 100)) : completed ? 100 : 0;
    return { total, done, percent };
  }

  const canSend = () => !!peer()?.online && ready();
  const draftValid = () => !!draft().trim() && new TextEncoder().encode(draft()).length <= MAX_TEXT_BYTES;

  async function keep(listener: Promise<() => void>) {
    const stop = await listener;
    if (disposed) stop();
    else unlisten.push(stop);
  }

  async function reloadTrusted() {
    try {
      const rows = await lan.listTrusted();
      if (!disposed) trusted.set(rows);
    } catch (error) {
      showError(error);
    }
  }

  async function reloadConversation() {
    const fingerprint = selected();
    if (!fingerprint) {
      messages.set([]);
      return;
    }
    try {
      const rows = await lan.getConversation(fingerprint);
      if (disposed || selected() !== fingerprint) return;
      messages.set(rows);
      toEnd();
    } catch (error) {
      showError(error);
    }
  }

  function transferChanged(task: LanTransferTask) {
    if (TERMINAL.has(task.state)) {
      batch(() => {
        liveTasks.set(liveTasks().filter(item => item.id !== task.id));
        // Cleared on every end, so a failed or cancelled transfer leaves nothing behind.
        const { [task.id]: _ended, ...rest } = progress();
        progress.set(rest);
      });
      if (task.peerFingerprint === selected()) void reloadConversation();
    } else if (liveTasks().some(item => item.id === task.id)) {
      liveTasks.set(liveTasks().map(item => (item.id === task.id ? task : item)));
    } else {
      liveTasks.set([...liveTasks(), task]);
      if (task.peerFingerprint === selected()) toEnd();
    }
  }

  async function load() {
    busy.set(true);
    try {
      await lan.start();
      if (disposed) return;
      const [device, config, tasks] = await Promise.all([lan.getLocalDevice(), lan.getSettings(), lan.listTransfers()]);
      if (disposed) return;
      batch(() => {
        localDevice.set(device);
        settings.set(config);
        liveTasks.set(tasks.filter(task => !TERMINAL.has(task.state)));
      });
      await reloadTrusted();
      stopListening();
      await keep(
        lan.onDevices(list => {
          if (!disposed) devices.set(list);
        })
      );
      await keep(
        lan.onPair(request => {
          if (disposed) return;
          // Neither shown nor queued twice.
          const known = (item: LanPairRequest | null) => item?.requestId === request.requestId;
          if (known(pairRequest()) || pairQueue.some(known)) return;
          if (pairRequest()) pairQueue.push(request);
          else pairRequest.set(request);
        })
      );
      await keep(
        lan.onIncoming(request => {
          if (disposed) return;
          const known = (item: LanIncomingRequest | null) => item?.taskId === request.taskId;
          if (known(incoming()) || incomingQueue.some(known)) return;
          if (incoming()) incomingQueue.push(request);
          else incoming.set(request);
        })
      );
      await keep(
        lan.onTransfer(task => {
          if (!disposed) transferChanged(task);
        })
      );
      await keep(
        lan.onProgress(sample => {
          if (!disposed) progress.set({ ...progress(), [sample.taskId]: sample });
        })
      );
      await keep(
        lan.onText(row => {
          if (disposed) return;
          if (row.peerFingerprint === selected()) void reloadConversation();
          else notify("lan.textReceived");
        })
      );
      if (disposed) return;
      await lan.refreshDevices();
      // The unicast scan finds peers where a router blocks multicast. It runs behind and streams
      // into the list as it goes.
      void lan.scanSubnet().catch(() => {});
      if (!disposed) ready.set(true);
    } catch (error) {
      if (!disposed) showError(error);
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  async function refresh() {
    if (busy()) return;
    if (!ready()) return load();
    try {
      await lan.refreshDevices();
      void lan.scanSubnet().catch(() => {});
      await reloadTrusted();
    } catch (error) {
      showError(error);
    }
  }

  function select(fingerprint: string) {
    if (selected() === fingerprint) return;
    batch(() => {
      selected.set(fingerprint);
      messages.set([]);
    });
    void reloadConversation();
  }

  async function pair(fingerprint: string) {
    if (pairingFp()) return;
    pairingFp.set(fingerprint);
    try {
      await lan.pair(fingerprint);
      if (disposed) return;
      await reloadTrusted();
      notify("lan.paired", "success");
      select(fingerprint);
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) pairingFp.set("");
    }
  }

  async function respondPair(accept: boolean) {
    const request = pairRequest();
    if (!request || responding()) return;
    responding.set(true);
    try {
      await lan.respondPair(request.requestId, accept);
      if (disposed) return;
      pairRequest.set(pairQueue.shift() ?? null);
      if (accept) {
        await reloadTrusted();
        notify("lan.paired", "success");
      }
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) responding.set(false);
    }
  }

  // Refused when left unanswered.
  effect(() => {
    const request = pairRequest();
    if (!request) return;
    const timer = setTimeout(() => {
      if (!disposed && untracked(pairRequest)?.requestId === request.requestId) void respondPair(false);
    }, PAIR_WINDOW);
    return () => clearTimeout(timer);
  });

  async function respondIncoming(accept: boolean) {
    const request = incoming();
    if (!request || responding()) return;
    responding.set(true);
    try {
      await lan.respondIncoming(request.taskId, accept, null);
      if (!disposed) incoming.set(incomingQueue.shift() ?? null);
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) responding.set(false);
    }
  }

  async function unpair(fingerprint: string) {
    if (!fingerprint) return;
    const approved = await confirm({
      title: "lan.unpair",
      body: "lan.unpairConfirm",
      confirmLabel: "lan.unpair",
      danger: true,
    });
    if (!approved) return;
    try {
      await lan.unpair(fingerprint);
      if (disposed) return;
      await reloadTrusted();
      if (selected() === fingerprint)
        batch(() => {
          selected.set("");
          messages.set([]);
        });
      notify("lan.unpaired", "success");
    } catch (error) {
      showError(error);
    }
  }

  /** Connects to a device by its address; answers whether it was found. */
  async function addManual(address: string) {
    try {
      await lan.addManualDevice(address);
      notify("lan.added", "success");
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function saveSettings(
    changes: Pick<LanSettings, "alias" | "discoverable" | "acceptIncoming" | "autoAcceptTrusted">
  ) {
    const current = settings();
    if (!current) return false;
    try {
      const updated = await lan.updateSettings({ ...current, ...changes });
      if (disposed) return false;
      settings.set(updated);
      notify("lan.saved", "success");
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function sendText() {
    if (!canSend() || !draftValid() || sending()) return;
    sending.set(true);
    const body = draft();
    const fingerprint = selected();
    try {
      await lan.sendText(fingerprint, body);
      if (disposed) return;
      if (selected() === fingerprint && draft() === body) draft.set("");
      await reloadConversation();
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) sending.set(false);
    }
  }

  async function pickAndSend() {
    if (!canSend()) return;
    try {
      const paths = await lan.pickFiles();
      if (disposed || !paths.length) return;
      await lan.sendFiles(selected(), paths);
    } catch (error) {
      showError(error);
    }
  }

  async function pasteFiles() {
    if (!canSend()) return;
    try {
      const files = await lan.clipboardFiles();
      if (disposed) return;
      if (!files.length) {
        notify("lan.noClipFiles");
        return;
      }
      await lan.sendFiles(selected(), files);
    } catch (error) {
      showError(error);
    }
  }

  /** Runs one action on a message's file. */
  async function onFile(item: ChatItem, action: "openPath" | "revealPath" | "copyFileToClipboard") {
    if (!item.savePath) return;
    try {
      await lan[action](item.savePath);
      if (action === "copyFileToClipboard") notify("lan.fileCopied", "success");
    } catch (error) {
      showError(error);
    }
  }

  async function copyText(item: ChatItem) {
    if (item.text == null) return;
    try {
      if ((await Clipboard.writeText(item.text)) === "failed") throw "logs.copyFailed";
      notify("lan.textCopied", "success");
    } catch (error) {
      showError(error);
    }
  }

  const forget = (item: ChatItem) =>
    messages.set(messages().filter(row => !(row.id === item.id && row.direction === item.direction)));

  async function remove(item: ChatItem) {
    const approved = await confirm({
      title: "lan.delete",
      // Only a received file goes with its record; anything else leaves the disk alone.
      body: item.direction === "receive" && item.savePath ? "lan.deleteConfirm" : "lan.deleteRecordConfirm",
      confirmLabel: "lan.delete",
      danger: true,
    });
    if (!approved) return;
    try {
      await lan.deleteFile(item.id);
      if (disposed) return;
      forget(item);
      notify("lan.deleted", "success");
    } catch (error) {
      showError(error);
    }
  }

  /** Sends a failed message again — its text, or its file from where it was — in place of the
   * failed one. Deleting a sent entry drops the record only, never the source file. */
  async function resend(item: ChatItem) {
    const fingerprint = selected();
    if (!fingerprint || (item.text == null && !item.savePath)) return;
    try {
      // Removed first: a file send only returns once it is done, and both would show until then.
      await lan.deleteFile(item.id);
      if (!disposed) forget(item);
      if (item.text != null) await lan.sendText(fingerprint, item.text);
      else await lan.sendFiles(fingerprint, [item.savePath!]);
    } catch (error) {
      showError(error);
    }
  }

  const control = (action: "pauseTransfer" | "resumeTransfer" | "cancelTransfer", id: string) =>
    lan[action](id).catch(showError);

  void load();

  return {
    localDevice,
    settings,
    trusted,
    selected,
    draft,
    busy,
    ready,
    sending,
    pairingFp,
    responding,
    pairRequest,
    incoming,
    paired,
    nearby,
    peer,
    timeline,
    transferProgress,
    canSend,
    draftValid,
    reloadTrusted,
    refresh,
    select,
    pair,
    respondPair,
    respondIncoming,
    unpair,
    addManual,
    saveSettings,
    sendText,
    pickAndSend,
    pasteFiles,
    onFile,
    copyText,
    remove,
    resend,
    control,
  };
}

export type Lan = ReturnType<typeof useLan>;
