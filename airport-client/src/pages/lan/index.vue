<script setup lang="ts">
  import { onMounted, onBeforeUnmount, ref, computed, nextTick, watch, type Component } from "vue";
  import {
    Monitor,
    Laptop,
    Smartphone,
    Tablet,
    Server,
    Tv,
    CircleHelp,
    RefreshCw,
    ArrowUp,
    Check,
    X,
    File as FileIcon,
    Radio,
    Link2,
    Unlink,
    Paperclip,
    FolderOpen,
    Copy,
    ClipboardPaste,
    Trash2,
    Pause,
    Play,
    MessageSquare,
    Plus,
    Settings,
    ShieldCheck,
    QrCode,
    ChevronRight,
    ChevronDown,
    CircleAlert,
  } from "@lucide/vue";
  import { useApp } from "../../composables/useApp";
  import FileTypeIcon from "../../components/FileTypeIcon.vue";
  import BaseButton from "../../components/ui/BaseButton.vue";
  import AddDeviceDialog from "../../components/lan/AddDeviceDialog.vue";
  import MyQrDialog from "../../components/lan/MyQrDialog.vue";
  import SettingsDialog from "../../components/lan/SettingsDialog.vue";
  import PairedManageDialog from "../../components/lan/PairedManageDialog.vue";
  import PairRequestDialog from "../../components/lan/PairRequestDialog.vue";
  import IncomingRequestDialog from "../../components/lan/IncomingRequestDialog.vue";
  import { notifications } from "../../lib/notifications";
  import { confirmation } from "../../lib/confirmation";
  import { clampIntoViewport } from "../../lib/floating";
  import type { NoticeKind } from "../../lib/notification-center";
  import type { MessageKey } from "../../i18n";
  import type {
    LanLocalDevice,
    LanDiscoveredDevice,
    LanTransferTask,
    LanHistoryEntry,
    LanSettings,
    LanDeviceType,
    LanTransferStateName,
    LanTrustedDevice,
    LanPairRequest,
    LanIncomingRequest,
    LanProgress,
  } from "../../lib/lan-transfer";
  import { MAX_TEXT_BYTES } from "../../lib/lan-transfer";

  type ChatItem = LanHistoryEntry & { live?: boolean };

  const { t, tx, bridge, locale } = useApp();
  const localDevice = ref<LanLocalDevice | null>(null);
  const settings = ref<LanSettings | null>(null);
  const devices = ref<LanDiscoveredDevice[]>([]);
  const trusted = ref<LanTrustedDevice[]>([]);
  const selected = ref("");
  const messages = ref<LanHistoryEntry[]>([]);
  const liveTasks = ref<LanTransferTask[]>([]);
  const progress = ref<Record<string, LanProgress>>({});
  const draft = ref("");
  const busy = ref(true);
  const ready = ref(false);
  const sending = ref(false);
  const pairingFp = ref("");
  const manualAddr = ref("");
  const adding = ref(false);
  const addDialog = ref<InstanceType<typeof AddDeviceDialog>>();
  const settingsDialog = ref<InstanceType<typeof SettingsDialog>>();
  const pairedDialog = ref<InstanceType<typeof PairedManageDialog>>();
  const qrDialog = ref<InstanceType<typeof MyQrDialog>>();
  const nameInput = ref("");
  const discoverableInput = ref(true);
  const acceptInput = ref(true);
  const autoAcceptInput = ref(true);
  const savingSettings = ref(false);
  const pairRequest = ref<LanPairRequest | null>(null);
  const pairQueue = ref<LanPairRequest[]>([]);
  const pairDialog = ref<InstanceType<typeof PairRequestDialog>>();
  const responding = ref(false);
  const incoming = ref<LanIncomingRequest | null>(null);
  const incomingQueue = ref<LanIncomingRequest[]>([]);
  const incomingDialog = ref<InstanceType<typeof IncomingRequestDialog>>();
  const timelineEl = ref<HTMLElement>();
  const menu = ref<{ x: number; y: number; item: ChatItem } | null>(null);
  const menuEl = ref<HTMLElement>();
  const menuReady = ref(false);
  let menuTrigger: HTMLElement | null = null;

  let unlisten: Array<() => void> = [];
  let disposed = false;

  const states: Record<LanTransferStateName, MessageKey> = {
    PENDING: "lan.statePending",
    WAITING_APPROVAL: "lan.stateWaiting",
    TRANSFERRING: "lan.stateTransferring",
    PAUSED: "lan.statePaused",
    COMPLETED: "lan.stateCompleted",
    FAILED: "lan.stateFailed",
    CANCELED: "lan.stateCanceled",
  };
  const stateLabel = (s: LanTransferStateName) => (Object.hasOwn(states, s) ? t(states[s]) : s);

  // Terminal transfer states: once reached, remove from the active list and clear the progress cache.
  const TERMINAL_STATES = new Set<LanTransferStateName>(["COMPLETED", "FAILED", "CANCELED"]);
  const isTerminal = (s: LanTransferStateName) => TERMINAL_STATES.has(s);

  // Device type to icon.
  const DEVICE_ICONS: Record<LanDeviceType, Component> = {
    desktop: Monitor,
    laptop: Laptop,
    phone: Smartphone,
    tablet: Tablet,
    server: Server,
    tv: Tv,
    unknown: CircleHelp,
  };
  function deviceIcon(type: LanDeviceType | null): Component {
    return (type && DEVICE_ICONS[type]) || CircleHelp;
  }
  function fmtSize(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = Math.max(0, bytes),
      i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value /= 1024;
      i++;
    }
    return `${i && value < 10 ? value.toFixed(1) : value.toFixed(0)} ${units[i]}`;
  }
  // WeChat-style friendly time: today shows only hour:minute, yesterday prefixes "yesterday", within a week uses the weekday, older adds month/day.
  function friendlyTime(sec: number | null): string {
    if (!sec) return "";
    const d = new Date(sec * 1000),
      now = new Date(),
      loc = locale.value;
    const hm = new Intl.DateTimeFormat(loc, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
    const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86400000);
    if (diffDays <= 0) return hm;
    if (diffDays === 1) return `${t("lan.yesterday")} ${hm}`;
    if (diffDays < 7) return `${new Intl.DateTimeFormat(loc, { weekday: "short" }).format(d)} ${hm}`;
    return `${new Intl.DateTimeFormat(loc, { month: "numeric", day: "numeric" }).format(d)} ${hm}`;
  }

  function showNotice(message: string, kind: NoticeKind = "success") {
    if (disposed) return;
    void notifications.show({ body: message, kind, native: false });
  }
  function showError(error: unknown) {
    showNotice(tx(error instanceof Error ? error.message : String(error)), "error");
  }

  // Paired devices (driven by the trusted list, overlaid with online/address info).
  const pairedList = computed(() =>
    trusted.value.map(tr => {
      const dev = devices.value.find(d => d.fingerprint === tr.fingerprint);
      return {
        fingerprint: tr.fingerprint,
        alias: dev?.alias || tr.alias,
        deviceType: dev?.deviceType ?? null,
        online: !!dev,
        address: dev?.address,
      };
    })
  );
  // Discovered but not-yet-paired devices.
  const discoveredUnpaired = computed(() =>
    devices.value.filter(d => !d.trusted && !trusted.value.some(tr => tr.fingerprint === d.fingerprint))
  );
  const selectedPeer = computed(() => {
    if (!selected.value) return null;
    const dev = devices.value.find(d => d.fingerprint === selected.value);
    const tr = trusted.value.find(x => x.fingerprint === selected.value);
    if (!dev && !tr) return null;
    return {
      fingerprint: selected.value,
      alias: dev?.alias || tr?.alias || selected.value,
      deviceType: dev?.deviceType ?? null,
      online: !!dev,
      address: dev?.address,
    };
  });
  const timeline = computed<ChatItem[]>(() => {
    const live: ChatItem[] = liveTasks.value
      .filter(tk => tk.peerFingerprint === selected.value)
      .map(tk => ({
        id: tk.id,
        direction: tk.direction,
        peerAlias: tk.peerAlias,
        peerFingerprint: tk.peerFingerprint,
        fileName: tk.fileName,
        size: tk.size,
        state: tk.state,
        finishedAt: null,
        savePath: tk.savePath ?? null,
        text: null,
        live: true,
      }));
    return [...messages.value, ...live];
  });
  function transferProgress(item: ChatItem) {
    const sample = progress.value[item.id];
    const completed = item.state === "COMPLETED";
    const total = Math.max(0, sample?.bytesTotal ?? item.size);
    const done = completed ? total : Math.min(total, Math.max(0, sample?.bytesDone ?? 0));
    const percent = total ? Math.min(100, Math.floor((done / total) * 100)) : completed ? 100 : 0;
    return { total, done, percent };
  }
  // WeChat-style time divider: show a centered time above the first timestamped message, or when the gap from the previous one is >= 5 minutes.
  function showTimeDivider(index: number): boolean {
    const cur = timeline.value[index];
    if (!cur?.finishedAt) return false;
    const prev = timeline.value[index - 1];
    if (!prev?.finishedAt) return true;
    return cur.finishedAt - prev.finishedAt >= 300;
  }
  const canSend = computed(() => !!selectedPeer.value?.online && ready.value);
  const draftValid = computed(
    () => !!draft.value.trim() && new TextEncoder().encode(draft.value).length <= MAX_TEXT_BYTES
  );

  async function keepListener(listener?: Promise<() => void>) {
    if (!listener) return;
    const stop = await listener;
    if (disposed) stop();
    else unlisten.push(stop);
  }
  async function scrollToEnd() {
    await nextTick();
    if (timelineEl.value) timelineEl.value.scrollTop = timelineEl.value.scrollHeight;
  }

  async function reloadTrusted() {
    try {
      trusted.value = await (await bridge()).lan.listTrusted();
    } catch (e) {
      showError(e);
    }
  }
  async function reloadConversation() {
    if (!selected.value) {
      messages.value = [];
      return;
    }
    try {
      const fp = selected.value;
      const rows = await (await bridge()).lan.getConversation(fp);
      if (!disposed && selected.value === fp) {
        messages.value = rows;
        void scrollToEnd();
      }
    } catch (e) {
      showError(e);
    }
  }

  async function load() {
    busy.value = true;
    try {
      const b = await bridge();
      await b.lan.start();
      if (disposed) return;
      const [device, config, tasks] = await Promise.all([
        b.lan.getLocalDevice(),
        b.lan.getSettings(),
        b.lan.listTransfers(),
      ]);
      if (disposed) return;
      localDevice.value = device;
      settings.value = config;
      liveTasks.value = tasks.filter(x => !isTerminal(x.state));
      await reloadTrusted();
      unlisten.forEach(stop => stop());
      unlisten = [];
      await keepListener(
        b.lan.onDevices(d => {
          if (!disposed) devices.value = d;
        })
      );
      await keepListener(
        b.lan.onPair(req => {
          if (disposed) return;
          // Don't enqueue the same request twice (showing or already queued); if one is being handled, queue it to avoid overwriting/losing it.
          if (
            pairRequest.value?.requestId === req.requestId ||
            pairQueue.value.some(p => p.requestId === req.requestId)
          )
            return;
          if (pairRequest.value) pairQueue.value.push(req);
          else pairRequest.value = req;
        })
      );
      await keepListener(
        b.lan.onIncoming(r => {
          if (disposed) return;
          // Don't enqueue the same request twice; if one is awaiting confirmation, queue it so concurrent incoming requests aren't silently dropped.
          if (incoming.value?.taskId === r.taskId || incomingQueue.value.some(x => x.taskId === r.taskId)) return;
          if (incoming.value) incomingQueue.value.push(r);
          else incoming.value = r;
        })
      );
      await keepListener(
        b.lan.onTransfer(task => {
          if (disposed) return;
          if (isTerminal(task.state)) {
            liveTasks.value = liveTasks.value.filter(x => x.id !== task.id);
            // Always clear the progress cache on terminal states, so failed/canceled entries don't linger.
            const { [task.id]: _drop, ...rest } = progress.value;
            progress.value = rest;
            if (task.peerFingerprint === selected.value) void reloadConversation();
          } else {
            const i = liveTasks.value.findIndex(x => x.id === task.id);
            if (i >= 0) liveTasks.value[i] = task;
            else {
              liveTasks.value.push(task);
              if (task.peerFingerprint === selected.value) void scrollToEnd();
            }
          }
        })
      );
      await keepListener(
        b.lan.onProgress(p => {
          if (!disposed) progress.value = { ...progress.value, [p.taskId]: p };
        })
      );
      await keepListener(
        b.lan.onText(row => {
          if (disposed) return;
          if (row.peerFingerprint === selected.value) void reloadConversation();
          else showNotice(t("lan.textReceived"), "info");
        })
      );
      if (disposed) return;
      await b.lan.refreshDevices();
      // The unicast TCP scan backstop finds peers even where a router blocks multicast. It runs
      // in the background and streams into the list as it goes.
      void b.lan.scanSubnet().catch(() => {});
      if (!disposed) ready.value = true;
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) busy.value = false;
    }
  }

  async function refresh() {
    if (busy.value) return;
    if (!ready.value) return load();
    try {
      const b = await bridge();
      await b.lan.refreshDevices();
      void b.lan.scanSubnet().catch(() => {}); // one unicast scan alongside the refresh
      await reloadTrusted();
    } catch (error) {
      showError(error);
    }
  }

  function selectDevice(fp: string) {
    if (selected.value === fp) return;
    selected.value = fp;
    messages.value = [];
    closeMenu();
    void reloadConversation();
  }

  async function pairDevice(fp: string) {
    if (pairingFp.value) return;
    pairingFp.value = fp;
    try {
      await (await bridge()).lan.pair(fp);
      if (disposed) return;
      await reloadTrusted();
      showNotice(t("lan.paired"));
      selectDevice(fp);
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) pairingFp.value = "";
    }
  }

  async function respondPair(accept: boolean) {
    const req = pairRequest.value;
    if (!req || responding.value) return;
    responding.value = true;
    try {
      await (await bridge()).lan.respondPair(req.requestId, accept);
      if (disposed) return;
      pairRequest.value = pairQueue.value.shift() ?? null;
      if (accept) {
        await reloadTrusted();
        showNotice(t("lan.paired"));
      }
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) responding.value = false;
    }
  }

  async function unpairDevice(fp: string) {
    // window.confirm is unreliable in Tauri WebViews (WKWebView may return false without
    // showing a dialog): use the app's own confirmation modal.
    if (!fp) return;
    if (
      !(await confirmation.request({
        title: "lan.unpair",
        body: "lan.unpairConfirm",
        confirmLabel: "lan.unpair",
        danger: true,
      }))
    )
      return;
    try {
      await (await bridge()).lan.unpair(fp);
      if (disposed) return;
      await reloadTrusted();
      if (selected.value === fp) {
        selected.value = "";
        messages.value = [];
      }
      showNotice(t("lan.unpaired"));
    } catch (error) {
      showError(error);
    }
  }
  function unpairSelected() {
    void unpairDevice(selected.value);
  }

  function openAdd() {
    manualAddr.value = "";
    addDialog.value?.open();
  }
  function openPaired() {
    void reloadTrusted();
    pairedDialog.value?.open();
  }
  function openQr() {
    qrDialog.value?.open();
  }
  // The add-device drawer: the plus slides it up from the bottom of the device bar, with no
  // backdrop, holding search nearby, my QR code and connect by hand. Clicking elsewhere
  // (window click to closeMenu) or the plus again closes it.
  const addSheetOpen = ref(false);
  // Collapsing the device sections; the paired one starts expanded.
  const pairedOpen = ref(true);
  const nearbyOpen = ref(true);
  function openAddSheet() {
    addSheetOpen.value = !addSheetOpen.value;
  }
  function pickSearch() {
    addSheetOpen.value = false;
    void refresh();
  }
  function pickQr() {
    addSheetOpen.value = false;
    openQr();
  }
  function pickManual() {
    addSheetOpen.value = false;
    openAdd();
  }
  function pickPaired() {
    addSheetOpen.value = false;
    openPaired();
  }
  function openSettings() {
    if (!settings.value) return;
    nameInput.value = settings.value.alias;
    discoverableInput.value = settings.value.discoverable;
    acceptInput.value = settings.value.acceptIncoming;
    autoAcceptInput.value = settings.value.autoAcceptTrusted;
    settingsDialog.value?.open();
    void reloadTrusted();
  }
  async function addManual() {
    const addr = manualAddr.value.trim();
    if (adding.value || !addr) return;
    adding.value = true;
    try {
      await (await bridge()).lan.addManualDevice(addr);
      manualAddr.value = "";
      addDialog.value?.close();
      showNotice(t("lan.added"));
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) adding.value = false;
    }
  }
  async function saveSettings() {
    if (!settings.value || savingSettings.value || !nameInput.value.trim()) return;
    savingSettings.value = true;
    try {
      const updated = await (
        await bridge()
      ).lan.updateSettings({
        ...settings.value,
        alias: nameInput.value.trim(),
        discoverable: discoverableInput.value,
        acceptIncoming: acceptInput.value,
        autoAcceptTrusted: autoAcceptInput.value,
      });
      if (disposed) return;
      settings.value = updated;
      settingsDialog.value?.close();
      showNotice(t("lan.saved"));
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) savingSettings.value = false;
    }
  }

  function onComposerEnter(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void sendText();
  }
  async function sendText() {
    if (!canSend.value || !draftValid.value || sending.value) return;
    sending.value = true;
    const body = draft.value,
      fingerprint = selected.value;
    try {
      await (await bridge()).lan.sendText(fingerprint, body);
      if (disposed) return;
      if (selected.value === fingerprint && draft.value === body) draft.value = "";
      await reloadConversation();
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) sending.value = false;
    }
  }

  async function pickAndSend() {
    if (!canSend.value) return;
    try {
      const b = await bridge();
      const paths = await b.lan.pickFiles();
      if (disposed || !paths.length) return;
      await b.lan.sendFiles(selected.value, paths);
    } catch (error) {
      showError(error);
    }
  }

  async function pasteFiles() {
    closeMenu();
    if (!canSend.value) return;
    try {
      const files = await (await bridge()).lan.clipboardFiles();
      if (disposed) return;
      if (!files.length) {
        showNotice(t("lan.noClipFiles"), "info");
        return;
      }
      await (await bridge()).lan.sendFiles(selected.value, files);
    } catch (error) {
      showError(error);
    }
  }
  async function onComposerPaste(event: ClipboardEvent) {
    if (event.clipboardData?.files.length) {
      event.preventDefault();
      await pasteFiles();
    }
  }

  // —— Bubble context menu ——
  async function openMenu(event: MouseEvent | KeyboardEvent, item: ChatItem) {
    event.preventDefault();
    closeMenu();
    if (item.live) return;
    const trigger = event.currentTarget as HTMLElement;
    menuTrigger = trigger.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? trigger;
    const bounds = trigger.getBoundingClientRect();
    menuReady.value = false;
    menu.value = {
      x: event instanceof MouseEvent ? event.clientX : bounds.left,
      y: event instanceof MouseEvent ? event.clientY : bounds.bottom,
      item,
    };
    const opened = menu.value;
    await nextTick();
    if (menu.value !== opened || !menuEl.value) return;
    const rect = menuEl.value.getBoundingClientRect(),
      gap = 8;
    opened.x = clampIntoViewport(opened.x, rect.width, window.innerWidth, gap);
    opened.y = clampIntoViewport(opened.y, rect.height, window.innerHeight, gap);
    menuReady.value = true;
    await nextTick();
    if (menu.value === opened)
      menuEl.value?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }
  function closeMenu() {
    menu.value = null;
    addSheetOpen.value = false;
  }
  function onBubbleKeydown(event: KeyboardEvent, item: ChatItem) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) void openMenu(event, item);
  }
  function onMenuKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
      menuTrigger?.focus({ preventScroll: true });
      return;
    }
    if (event.key === "Tab") {
      closeMenu();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  }
  async function openFile(item: ChatItem) {
    closeMenu();
    if (item.savePath) {
      try {
        await (await bridge()).lan.openPath(item.savePath);
      } catch (e) {
        showError(e);
      }
    }
  }
  async function revealFile(item: ChatItem) {
    closeMenu();
    if (item.savePath) {
      try {
        await (await bridge()).lan.revealPath(item.savePath);
      } catch (e) {
        showError(e);
      }
    }
  }
  async function copyFile(item: ChatItem) {
    closeMenu();
    if (item.savePath) {
      try {
        await (await bridge()).lan.copyFileToClipboard(item.savePath);
        showNotice(t("lan.fileCopied"));
      } catch (e) {
        showError(e);
      }
    }
  }
  async function copyTextItem(item: ChatItem) {
    closeMenu();
    if (item.text == null) return;
    try {
      await navigator.clipboard.writeText(item.text);
      showNotice(t("lan.textCopied"));
    } catch (e) {
      showError(e);
    }
  }
  async function deleteItem(item: ChatItem) {
    closeMenu();
    if (
      !(await confirmation.request({
        title: "lan.delete",
        // Only a received file goes with its record; anything else leaves the disk alone.
        body: item.direction === "receive" && item.savePath ? "lan.deleteConfirm" : "lan.deleteRecordConfirm",
        confirmLabel: "lan.delete",
        danger: true,
      }))
    )
      return;
    try {
      await (await bridge()).lan.deleteFile(item.id);
      if (disposed) return;
      messages.value = messages.value.filter(m => !(m.id === item.id && m.direction === item.direction));
      showNotice(t("lan.deleted"));
    } catch (e) {
      showError(e);
    }
  }

  // Resends an outgoing message that failed, using the original content - the text, or the
  // file's source path - and then removes the old failed entry. Deleting a sent entry drops the
  // history record only and leaves the source file alone. The messenger convention.
  async function resend(item: ChatItem) {
    const fp = selected.value;
    if (!fp) return;
    if (item.text == null && !item.savePath) return;
    try {
      const b = await bridge();
      // Remove the old failed entry before resending. lanSendFiles only resolves once the whole
      // transfer is done, so deleting afterwards would leave both bubbles on screen at once, the
      // old failure and the new transfer.
      await b.lan.deleteFile(item.id);
      if (!disposed) {
        messages.value = messages.value.filter(m => !(m.id === item.id && m.direction === item.direction));
      }
      if (item.text != null) {
        await b.lan.sendText(fp, item.text);
      } else if (item.savePath) {
        await b.lan.sendFiles(fp, [item.savePath]);
      }
    } catch (e) {
      showError(e);
    }
  }

  async function cancelTask(id: string) {
    try {
      await (await bridge()).lan.cancelTransfer(id);
    } catch (e) {
      showError(e);
    }
  }
  async function pauseTask(id: string) {
    try {
      await (await bridge()).lan.pauseTransfer(id);
    } catch (e) {
      showError(e);
    }
  }
  async function resumeTask(id: string) {
    try {
      await (await bridge()).lan.resumeTransfer(id);
    } catch (e) {
      showError(e);
    }
  }

  let pairExpiry: ReturnType<typeof setTimeout> | null = null;
  watch(pairRequest, async () => {
    await nextTick();
    if (disposed) return;
    if (pairExpiry) {
      clearTimeout(pairExpiry);
      pairExpiry = null;
    }
    if (pairRequest.value && !pairDialog.value?.isOpen()) pairDialog.value?.open();
    else if (!pairRequest.value) pairDialog.value?.close();
    // A pairing confirmation expires after 30s: a timeout refuses it and closes the dialog, the
    // same window as the backend's decide_pair.
    if (pairRequest.value) {
      const expiring = pairRequest.value.requestId;
      pairExpiry = setTimeout(() => {
        if (!disposed && pairRequest.value?.requestId === expiring) {
          void respondPair(false);
        }
      }, 30_000);
    }
  });
  watch(incoming, async () => {
    await nextTick();
    if (disposed) return;
    if (incoming.value && !incomingDialog.value?.isOpen()) incomingDialog.value?.open();
    else if (!incoming.value) incomingDialog.value?.close();
  });
  async function respondIncoming(accept: boolean) {
    if (responding.value || !incoming.value) return;
    const req = incoming.value;
    responding.value = true;
    try {
      await (await bridge()).lan.respondIncoming(req.taskId, accept, null);
      if (!disposed) incoming.value = incomingQueue.value.shift() ?? null;
    } catch (error) {
      showError(error);
    } finally {
      if (!disposed) responding.value = false;
    }
  }

  onMounted(() => {
    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("blur", closeMenu);
    void load();
  });
  onBeforeUnmount(() => {
    disposed = true;
    if (pairExpiry) {
      clearTimeout(pairExpiry);
      pairExpiry = null;
    }
    unlisten.forEach(fn => fn());
    unlisten = [];
    window.removeEventListener("click", closeMenu);
    window.removeEventListener("resize", closeMenu);
    window.removeEventListener("blur", closeMenu);
    pairDialog.value?.close();
    incomingDialog.value?.close();
    addDialog.value?.close();
    settingsDialog.value?.close();
    pairedDialog.value?.close();
    qrDialog.value?.close();
  });
</script>

<template>
  <section class="lan" :aria-label="t('nav.lanTransfer')">
    <div class="chat-shell">
      <!-- Left column: paired + pairable devices -->
      <aside class="sidebar">
        <header class="sidebar-top">
          <div class="rail-heading">
            <strong class="rail-title">{{ t("lan.devices") }}</strong>
            <span
              v-if="localDevice && settings"
              class="local-state"
              role="img"
              :title="`${localDevice.alias} · ${t(settings.discoverable ? 'lan.visible' : 'lan.hidden')}`"
              :aria-label="`${localDevice.alias} · ${t(settings.discoverable ? 'lan.visible' : 'lan.hidden')}`"
              ><span class="dot" :class="{ on: settings.discoverable }"
            /></span>
          </div>
          <div class="rail-tools">
            <BaseButton
              class="icon-btn"
              :disabled="busy"
              :title="t('lan.refresh')"
              :aria-label="t('lan.refresh')"
              @click="refresh"
            >
              <RefreshCw :size="16" :class="{ spin: busy }" />
            </BaseButton>
            <BaseButton
              class="icon-btn add-btn"
              :class="{ active: addSheetOpen }"
              :title="t('lan.addDevice')"
              :aria-label="t('lan.addDevice')"
              @click.stop="openAddSheet"
            >
              <Plus :size="17" />
            </BaseButton>
            <BaseButton
              class="icon-btn"
              :title="t('lan.settingsTitle')"
              :aria-label="t('lan.settingsTitle')"
              @click="openSettings"
            >
              <Settings :size="16" />
            </BaseButton>
          </div>
        </header>

        <div class="sidebar-scroll">
          <!-- Paired: collapsible, expanded to start -->
          <section class="device-group">
            <button
              type="button"
              class="group-label toggle"
              :aria-expanded="pairedOpen"
              @click="pairedOpen = !pairedOpen"
            >
              {{ t("lan.pairedSection") }}<span class="count"> · {{ pairedList.length }}</span>
              <ChevronDown :size="14" class="caret" :class="{ collapsed: !pairedOpen }" />
            </button>
            <template v-if="pairedOpen">
              <BaseButton
                v-for="d in pairedList"
                :key="d.fingerprint"
                class="conv"
                :aria-pressed="selected === d.fingerprint"
                :class="{ active: selected === d.fingerprint, offline: !d.online }"
                @click="selectDevice(d.fingerprint)"
              >
                <span class="conv-ico"><component :is="deviceIcon(d.deviceType)" :size="20" /></span>
                <span class="conv-meta"
                  ><strong :title="d.alias">{{ d.alias }}</strong
                  ><small :title="d.address"
                    ><span class="dot" :class="{ on: d.online }" /><span>{{
                      t(d.online ? "lan.peerOnline" : "lan.peerOffline")
                    }}</span
                    ><span v-if="d.online && d.address" class="peer-address"> · {{ d.address }}</span></small
                  ></span
                >
              </BaseButton>
              <p v-if="!pairedList.length" class="group-empty">{{ t("lan.noPairedHint") }}</p>
            </template>
          </section>

          <!-- Nearby devices: collapsible -->
          <section class="device-group">
            <button
              type="button"
              class="group-label toggle"
              :aria-expanded="nearbyOpen"
              @click="nearbyOpen = !nearbyOpen"
            >
              {{ t("lan.discoveredSection") }}<span class="count"> · {{ discoveredUnpaired.length }}</span>
              <ChevronDown :size="14" class="caret" :class="{ collapsed: !nearbyOpen }" />
            </button>
            <template v-if="nearbyOpen">
              <div v-for="d in discoveredUnpaired" :key="d.fingerprint" class="conv discover">
                <span class="conv-ico"><component :is="deviceIcon(d.deviceType)" :size="20" /></span>
                <span class="conv-meta"
                  ><strong :title="d.alias">{{ d.alias }}</strong
                  ><small :title="d.address">{{ d.address }}</small></span
                >
                <BaseButton
                  class="pair-btn"
                  :aria-label="`${t('lan.pair')} · ${d.alias}`"
                  :disabled="!!pairingFp || !ready"
                  :aria-busy="pairingFp === d.fingerprint"
                  @click="pairDevice(d.fingerprint)"
                >
                  <Link2 :size="13" />{{ t(pairingFp === d.fingerprint ? "lan.pairing" : "lan.pair") }}
                </BaseButton>
              </div>
              <div v-if="!discoveredUnpaired.length" class="nearby-empty" role="status">
                <Radio :size="26" :stroke-width="1.4" />
                <p>{{ t(busy ? "lan.searching" : "lan.nearbyEmpty") }}</p>
              </div>
            </template>
          </section>
        </div>

        <!-- The add-device drawer: it slides up inside the device bar, with no backdrop -->
        <Transition name="add-sheet">
          <div v-if="addSheetOpen" class="add-sheet" @click.stop>
            <div class="add-sheet-head">
              <BaseButton class="icon-btn" :aria-label="t('common.close')" @click="addSheetOpen = false">
                <X :size="16" />
              </BaseButton>
            </div>
            <button type="button" class="add-row" @click="pickSearch">
              <span class="add-ico"><Radio :size="16" /></span>
              <span class="add-text">{{ t("lan.searchNearby") }}</span>
              <ChevronRight :size="16" class="add-chev" />
            </button>
            <button type="button" class="add-row" @click="pickQr">
              <span class="add-ico"><QrCode :size="16" /></span>
              <span class="add-text">{{ t("lan.myQr") }}</span>
              <ChevronRight :size="16" class="add-chev" />
            </button>
            <button type="button" class="add-row" @click="pickManual">
              <span class="add-ico"><Link2 :size="16" /></span>
              <span class="add-text">{{ t("lan.manualConnect") }}</span>
              <ChevronRight :size="16" class="add-chev" />
            </button>
            <button type="button" class="add-row" @click="pickPaired">
              <span class="add-ico"><ShieldCheck :size="16" /></span>
              <span class="add-text">{{ t("lan.managePaired") }}</span>
              <ChevronRight :size="16" class="add-chev" />
            </button>
          </div>
        </Transition>
      </aside>

      <!-- Right column: conversation -->
      <div class="chat">
        <template v-if="selectedPeer">
          <header class="chat-head">
            <span class="chat-head-icon"><component :is="deviceIcon(selectedPeer.deviceType)" :size="18" /></span>
            <div class="chat-head-meta">
              <strong :title="selectedPeer.alias">{{ selectedPeer.alias }}</strong>
              <small :title="selectedPeer.address"
                ><span class="dot" :class="{ on: selectedPeer.online }" />{{
                  t(selectedPeer.online ? "lan.peerOnline" : "lan.peerOffline")
                }}<span v-if="selectedPeer.address" class="peer-address"> · {{ selectedPeer.address }}</span></small
              >
            </div>
            <BaseButton
              class="icon-btn danger"
              :title="t('lan.unpair')"
              :aria-label="t('lan.unpair')"
              @click="unpairSelected"
            >
              <Unlink :size="16" />
            </BaseButton>
          </header>

          <div ref="timelineEl" class="timeline" @scroll="closeMenu">
            <div v-if="!timeline.length" class="timeline-empty">
              <MessageSquare :size="26" :stroke-width="1.4" /><span>{{ t("lan.emptyChat") }}</span>
            </div>
            <template v-for="(item, index) in timeline" :key="`${item.id}-${item.direction}`">
              <div v-if="showTimeDivider(index)" class="time-divider">
                <span>{{ friendlyTime(item.finishedAt) }}</span>
              </div>
              <div class="row" :class="item.direction === 'send' ? 'me' : 'peer'">
                <button
                  v-if="item.direction === 'send' && (item.state === 'FAILED' || item.state === 'CANCELED')"
                  type="button"
                  class="resend-btn"
                  :title="t('lan.resend')"
                  :aria-label="t('lan.resend')"
                  @click="resend(item)"
                >
                  <CircleAlert :size="18" />
                </button>
                <div
                  class="bubble"
                  :class="{ file: item.text == null }"
                  :tabindex="item.text != null || !item.savePath ? 0 : undefined"
                  @contextmenu="openMenu($event, item)"
                  @keydown="onBubbleKeydown($event, item)"
                >
                  <!-- Text bubble -->
                  <p v-if="item.text != null" class="bubble-text">{{ item.text }}</p>
                  <!-- File bubble -->
                  <template v-else>
                    <BaseButton
                      class="file-row"
                      :disabled="!item.savePath || item.live"
                      :aria-label="`${t('lan.openFile')} · ${item.fileName}`"
                      @click="openFile(item)"
                    >
                      <span class="file-ico"><FileTypeIcon :name="item.fileName" /></span>
                      <span class="file-info"
                        ><strong :title="item.fileName">{{ item.fileName }}</strong
                        ><span class="file-meta"
                          ><small>{{ fmtSize(item.size) }}</small
                          ><small v-if="!item.live" class="file-state" :data-state="item.state"
                            ><Check v-if="item.state === 'COMPLETED'" :size="12" />{{ stateLabel(item.state) }}</small
                          ></span
                        ></span
                      >
                    </BaseButton>
                    <div
                      v-if="item.live"
                      class="prog"
                      :class="{ failed: item.state === 'FAILED' || item.state === 'CANCELED' }"
                    >
                      <div
                        class="prog-bar"
                        role="progressbar"
                        :aria-label="`${item.fileName} · ${stateLabel(item.state)}`"
                        :aria-valuenow="transferProgress(item).percent"
                        aria-valuemin="0"
                        aria-valuemax="100"
                      >
                        <i :style="{ transform: `scaleX(${transferProgress(item).percent / 100})` }" />
                      </div>
                      <div class="progress-metrics">
                        <span
                          >{{ fmtSize(transferProgress(item).done) }} /
                          {{ fmtSize(transferProgress(item).total) }}</span
                        ><span>{{ transferProgress(item).percent }}%</span>
                      </div>
                      <div class="prog-act">
                        <span>{{ stateLabel(item.state) }}</span>
                        <BaseButton
                          v-if="item.state === 'TRANSFERRING'"
                          :title="t('lan.pause')"
                          :aria-label="t('lan.pause')"
                          @click="pauseTask(item.id)"
                        >
                          <Pause :size="13" />
                        </BaseButton>
                        <BaseButton
                          v-if="item.state === 'PAUSED'"
                          :title="t('lan.resume')"
                          :aria-label="t('lan.resume')"
                          @click="resumeTask(item.id)"
                        >
                          <Play :size="13" />
                        </BaseButton>
                        <BaseButton :title="t('lan.cancel')" :aria-label="t('lan.cancel')" @click="cancelTask(item.id)">
                          <X :size="13" />
                        </BaseButton>
                      </div>
                    </div>
                  </template>
                </div>
              </div>
            </template>
          </div>

          <footer class="composer">
            <BaseButton
              class="icon-btn"
              :disabled="!canSend"
              :title="t('lan.send')"
              :aria-label="t('lan.send')"
              @click="pickAndSend"
            >
              <Paperclip :size="18" />
            </BaseButton>
            <div class="composer-input">
              <textarea
                v-model="draft"
                :aria-label="t('lan.msgPlaceholder')"
                :placeholder="canSend ? t('lan.msgPlaceholder') : t('lan.pairToStart')"
                :disabled="!canSend"
                rows="1"
                :maxlength="MAX_TEXT_BYTES"
                @paste="onComposerPaste"
                @keydown.enter.exact="onComposerEnter"
              />
              <BaseButton
                class="send-btn"
                :disabled="!canSend || !draftValid || sending"
                :title="t('lan.sendMessage')"
                :aria-label="t('lan.sendMessage')"
                @click="sendText"
              >
                <ArrowUp :size="16" />
              </BaseButton>
            </div>
          </footer>
        </template>

        <div v-else class="chat-placeholder">
          <span class="placeholder-mark"><MessageSquare :size="27" :stroke-width="1.5" /></span>
          <strong>{{ t("lan.pickChat") }}</strong>
          <p>{{ t("lan.pairToStart") }}</p>
        </div>
      </div>
    </div>

    <!-- Bubble context menu -->
    <Teleport to="body">
      <div
        v-if="menu"
        ref="menuEl"
        class="ctx-menu"
        role="menu"
        :style="{
          left: menu.x + 'px',
          top: menu.y + 'px',
          visibility: menuReady ? 'visible' : 'hidden',
        }"
        @click.stop
        @contextmenu.prevent
        @keydown="onMenuKeydown"
      >
        <template v-if="menu.item.text != null">
          <BaseButton role="menuitem" @click="copyTextItem(menu.item)">
            <Copy :size="15" />{{ t("lan.copy") }}
          </BaseButton>
          <BaseButton role="menuitem" @click="pasteFiles">
            <ClipboardPaste :size="15" />{{ t("lan.paste") }}
          </BaseButton>
          <BaseButton role="menuitem" class="danger" @click="deleteItem(menu.item)">
            <Trash2 :size="15" />{{ t("lan.delete") }}
          </BaseButton>
        </template>
        <template v-else>
          <BaseButton
            role="menuitem"
            :disabled="!menu.item.savePath"
            :title="!menu.item.savePath ? t('native.lanFileUnavailable') : undefined"
            @click="copyFile(menu.item)"
          >
            <Copy :size="15" />{{ t("lan.copy") }}
          </BaseButton>
          <BaseButton role="menuitem" class="danger" @click="deleteItem(menu.item)">
            <Trash2 :size="15" />{{ t("lan.delete") }}
          </BaseButton>
          <div class="ctx-separator" role="separator" />
          <BaseButton
            role="menuitem"
            :disabled="!menu.item.savePath"
            :title="!menu.item.savePath ? t('native.lanFileUnavailable') : undefined"
            @click="openFile(menu.item)"
          >
            <FileIcon :size="15" />{{ t("lan.openFile") }}
          </BaseButton>
          <BaseButton
            role="menuitem"
            :disabled="!menu.item.savePath"
            :title="!menu.item.savePath ? t('native.lanFileUnavailable') : undefined"
            @click="revealFile(menu.item)"
          >
            <FolderOpen :size="15" />{{ t("lan.openFolder") }}
          </BaseButton>
        </template>
      </div>
    </Teleport>

    <!-- Add device -->
    <AddDeviceDialog ref="addDialog" v-model:addr="manualAddr" :adding="adding" @submit="addManual" />

    <!-- My QR code: for mobile to scan and connect directly -->
    <MyQrDialog ref="qrDialog" :device="localDevice" />

    <!-- Settings -->
    <SettingsDialog
      ref="settingsDialog"
      v-model:name="nameInput"
      v-model:discoverable="discoverableInput"
      v-model:accept="acceptInput"
      v-model:autoAccept="autoAcceptInput"
      :saving="savingSettings"
      @submit="saveSettings"
    />

    <!-- Paired device management -->
    <PairedManageDialog ref="pairedDialog" :trusted="trusted" @unpair="unpairDevice" />

    <!-- Pair request -->
    <PairRequestDialog ref="pairDialog" :request="pairRequest" :responding="responding" @respond="respondPair" />

    <!-- Unpaired (third-party LocalSend) fallback: confirm one at a time -->
    <IncomingRequestDialog
      ref="incomingDialog"
      :incoming="incoming"
      :responding="responding"
      @respond="respondIncoming"
    />
  </section>
</template>
<style scoped lang="scss" src="./index.scss"></style>
