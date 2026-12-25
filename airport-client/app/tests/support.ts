// The whole app over a stand-in core: the download, the saved file and the connection are fakes;
// parsing, the converter and the core's pre-check are the real ones.
import { open } from "nsh/test";

export const clash = `proxies:
  - {name: Tokyo, type: trojan, server: 127.0.0.1, port: 443, password: example-password}
proxy-groups:
  - {name: Proxy, type: select, proxies: [Tokyo, DIRECT]}
rules: ["MATCH,Proxy"]`;

export const kept = {
  id: "kept",
  name: "Office",
  url: "https://example.test/office",
  raw: JSON.stringify({ outbounds: [{ type: "socks", tag: "Office", server: "127.0.0.1", server_port: 1080 }] }),
  updatedAt: "2026-01-02T03:04:05.000Z",
  usage: { upload: 1073741824, download: 1073741824, total: 4294967296, expire: 4102444800 },
};

const connection = (id: string, processPath: string, host: string) => ({
  id,
  metadata: {
    host,
    destinationIP: "192.0.2.10",
    destinationPort: "443",
    processPath,
    network: "tcp",
    type: "Tun",
    sourceIP: "127.0.0.1",
    sourcePort: "50000",
  },
  upload: 1024,
  download: 4096,
  uploadSpeed: 128,
  downloadSpeed: 2048,
  start: "2026-01-02T03:04:05Z",
  chains: ["Tokyo", "select"],
  rule: "final",
  rulePayload: "",
});

/** Answers what the shell asks of the native core, remembering the requests. Passing `restoring`
 * means the supervisor restarted the app with a connection to restore, and holds that connect until
 * the promise settles. */
function standInCore(restoring?: Promise<void>) {
  const settings: Record<string, unknown> = {};
  const active = [
    connection("a1", "/Applications/Safari.app/Contents/MacOS/Safari", "example.test"),
    connection("a2", "/usr/bin/curl (alex)", "api.example.test"),
  ];
  const closed = [connection("c1", "/usr/bin/curl (alex)", "old.example.test")];
  const calls: string[] = [];
  const saved: string[] = [];
  let shortcuts = {
    enabled: false,
    showWindow: "CommandOrControl+Shift+A",
    toggleConnection: "CommandOrControl+Shift+X",
    toggleRoute: "CommandOrControl+Shift+M",
  };
  let phase = "IDLE";
  const snapshot = () =>
    JSON.stringify({ phase, message: phase === "CONNECTED" ? "status.ready" : "status.idle", mode: "system" });
  const probes: string[] = [];
  const logs: string[] = [
    "2026-01-02 03:04:05  [INFO] log.clientStarted",
    "2026-01-02 03:04:06 INFO[0001] outbound/trojan[Tokyo]: connected example.test:443",
    "2026-01-02 03:04:07 ERROR[0002] dial token=example-secret failed",
  ];
  // The transfer service: one paired device that is out of sight, with a little history. Nothing
  // is announced or listened to, and no event arrives (stand-ins receive no callbacks).
  const phone = "ab".repeat(32);
  const transfer = {
    alias: "Test Mac",
    discoverable: true,
    acceptIncoming: true,
    autoAcceptTrusted: false,
    defaultSaveDir: "/tmp/ClashNova-received",
    maxConcurrent: 2,
  };
  const record = (id: string, direction: string, fields: object) => ({
    id,
    direction,
    peerAlias: "Pixel",
    peerFingerprint: phone,
    fileName: "",
    size: 5,
    state: "COMPLETED",
    finishedAt: 1767323045,
    savePath: null,
    text: null,
    ...fields,
  });
  let conversation = [
    record("t1", "send", { text: "hello from here" }),
    record("f1", "receive", { fileName: "photo.jpg", size: 2048, savePath: "/tmp/ClashNova-received/photo.jpg" }),
  ];
  const module = {
    "LanTransfer.on": async () => () => {},
    "LanTransfer.start": async () => {},
    "LanTransfer.localDevice": async () =>
      JSON.stringify({ alias: transfer.alias, fingerprint: "cd".repeat(32), deviceType: "laptop", port: 53317 }),
    "LanTransfer.settings": async () => JSON.stringify(transfer),
    "LanTransfer.updateSettings": async (value: string) => {
      Object.assign(transfer, JSON.parse(value));
      calls.push(`lan alias ${transfer.alias}`);
      return JSON.stringify(transfer);
    },
    "LanTransfer.trusted": async () =>
      JSON.stringify([{ fingerprint: phone, alias: "Pixel", platform: null, autoAccept: false }]),
    "LanTransfer.transfers": async () => "[]",
    "LanTransfer.conversation": async () => JSON.stringify(conversation),
    "LanTransfer.delete": async (id: string) => {
      calls.push(`lan delete ${id}`);
      conversation = conversation.filter(item => item.id !== id);
    },
    "LanTransfer.refreshDevices": async () => {},
    "LanTransfer.scanSubnet": async () => {},
    "LanTransfer.addManualDevice": async (address: string) => {
      calls.push(`lan add ${address}`);
      return JSON.stringify({ fingerprint: "ef".repeat(32), alias: "Desk", address, port: 53317, trusted: false });
    },
    "Probe.begin": async (_config: string, tags: string[]) => {
      probes.push(`begin ${tags.join(",")}`);
      return "1";
    },
    "Probe.delay": async (_session: string, tag: string) => {
      if (tag.includes("Down")) throw new Error("native.probeTimedOut");
      return JSON.stringify({ delay: tag.length * 10, coldDelay: tag.length * 30, warmed: true });
    },
    "Probe.end": async () => void probes.push("end"),
    // Stand-ins receive no callbacks, so no progress is reported here.
    "Probe.speed": async () => {
      probes.push("speed");
      return JSON.stringify({ mbps: 186.4, peakMbps: 210, bytes: 233_000_000, millis: 10_000 });
    },
    "Probe.speedUp": async () => JSON.stringify({ mbps: 42.5, peakMbps: 51, bytes: 53_000_000, millis: 10_000 }),
    "Probe.unlock": async (_session: string, _tag: string, services: string[]) => {
      probes.push(`unlock ${services.join(",")}`);
      return JSON.stringify({
        items: services.map(serviceId => ({
          serviceId,
          status: serviceId === "netflix" ? "region_blocked" : "available",
          region: serviceId === "netflix" ? "JP" : "",
        })),
        cancelled: false,
      });
    },
    "Connection.start": async () => {},
    "Connection.onState": async () => () => {},
    "Connection.onProgress": async () => () => {},
    "Connection.state": async () => snapshot(),
    "Connection.connect": async (mode: string) => {
      calls.push(`connect ${mode}`);
      await restoring;
      phase = "CONNECTED";
      return snapshot();
    },
    "Connection.disconnect": async () => {
      calls.push("disconnect");
      phase = "IDLE";
      return snapshot();
    },
    "Connection.selectNode": async () => {},
    "Connection.autoSelection": async () => "null",
    "Connection.watch": async () => {},
    "Connection.readLogs": async () => [...logs],
    "Connections.list": async () =>
      JSON.stringify({ session: 7, running: true, uploadTotal: 0, downloadTotal: 0, active, closed }),
    "Connections.close": async (session: number, id: string | null) => {
      calls.push(`close ${session} ${id ?? "all"}`);
      for (let i = active.length - 1; i >= 0; i--)
        if (id === null || active[i].id === id) closed.push(...active.splice(i, 1));
    },
    "Connections.icon": async () => null,
    "Connections.setPolicy": async (app: string, policy: string) => {
      calls.push(`policy ${app} ${policy}`);
      const policies = { ...(settings.appPolicies as Record<string, string> | undefined) };
      if (policy === "inherit") delete policies[app];
      else policies[app] = policy;
      settings.appPolicies = policies;
      return JSON.stringify({ policies, applied: true, closed: 0 });
    },
    "Settings.get": async (key: string) => JSON.stringify(settings[key] ?? null),
    "Settings.set": async (key: string, value: string) => void (settings[key] = JSON.parse(value)),
    "Rules.import": async (url: string | null, viaProxy: boolean) => {
      calls.push(`import ${url} ${viaProxy}`);
      return JSON.stringify({
        source: url,
        size: 2048,
        digest: "a".repeat(64),
        rules: [{ domain_suffix: [".ads.test"] }],
      });
    },
    "Connection.traffic": async () =>
      JSON.stringify({
        session: 1,
        running: phase === "CONNECTED",
        uploadTotal: 1024,
        downloadTotal: 2048,
        uploadSpeed: 512,
        downloadSpeed: 1536,
        history: [{ ageMs: 500, down: 1536, up: 512 }],
      }),
    "Connection.shutdown": async () => void calls.push("shutdown"),
    "Connection.takeCrashRecovery": async () => restoring !== undefined,
    "Connection.onSpeed": async () => () => {},
    "Connection.setMode": async (mode: string) => void calls.push(`mode ${mode}`),
    "Desktop.logDirectory": async () => "/tmp/ClashNova",
    "Desktop.removeLegacyAutostart": async () => false,
    "Desktop.openLogDirectory": async () => void calls.push("open logs"),
    "Desktop.shortcuts": async () => JSON.stringify({ config: shortcuts, error: null }),
    "Desktop.checkShortcuts": async () => {},
    "Desktop.saveShortcuts": async (config: string) => {
      shortcuts = JSON.parse(config);
      calls.push("save shortcuts");
    },
    "Network.proxyDiagnostics": async () => "native.systemProxyDisabled",
    "Network.lanAddresses": async () => JSON.stringify([{ interface: "en0", ip: "192.168.1.20" }]),
    "Network.saveSettings": async (value: string) => {
      calls.push(`network ${value}`);
      return value;
    },
    "Network.tunStatus": async () =>
      JSON.stringify({ ready: false, running: false, outdated: false, message: "tun.tunServiceHasNotBeen" }),
    "Network.installTun": async () => {
      calls.push("install tun");
      return JSON.stringify({ ready: true, running: true, outdated: false, message: "tun.tunServiceHasNotBeen" });
    },
    "Network.uninstallTun": async () =>
      JSON.stringify({ ready: false, running: false, outdated: false, message: "tun.tunServiceHasNotBeen" }),
    "Profile.save": async (config: string) => void saved.push(config),
    "Profile.mirror": async () => {},
    "Profile.clear": async () => void calls.push("clear"),
    "Network.settings": async () => JSON.stringify({ proxyPort: 2081, allowLan: false, tun: {} }),
    "Network.inspectPort": async () => "null",
    "Network.check": async () => {
      calls.push("network check");
      return JSON.stringify({
        repair: { connection: "off", systemProxy: "off", systemProxyError: null },
        localOk: true,
        proxy: "off",
        dnsOk: !calls.includes("dns broken") || calls.includes("flush dns"),
        exitIp: "203.0.113.7",
        directIp: "203.0.113.7",
        ipv6Ip: "",
        proxyIpv6Ip: "",
        connected: false,
        mode: "system",
        tunIpv6: true,
      });
    },
    "Network.stun": async () => JSON.stringify({ kind: "addresses", ips: ["8.8.4.4"] }),
    "Network.flushDns": async () => void calls.push("flush dns"),
    "Network.exitInfo": async (viaProxy: boolean) =>
      JSON.stringify({
        ip: "203.0.113.7",
        country: "JP",
        viaProxy,
        checkedAt: "2026-01-02T03:04:05.000Z",
        source: "example",
        geo: { isp: "Example ISP", organization: "", region: "", city: "Tokyo", timezone: "Asia/Tokyo" },
      }),
  };
  return { module, calls, saved, probes, logs, settings };
}

/** Starts the app with `stored` on disk and every download answering `body`, on the
 * subscriptions page. The core is a stand-in that records what it was asked. */
export async function launch(
  body = clash,
  stored: object[] = [],
  {
    clock,
    restoring,
    provider,
    platform = "macos",
    link,
    server = "",
    network,
    storage,
    update = {},
    preset,
    stay,
    legacyAutostart = false,
  }: {
    clock?: { time: Date };
    restoring?: Promise<void>;
    provider?: () => string;
    platform?: "macos" | "linux" | "windows";
    /** The link that launched the app. */
    link?: string;
    /** The account server the build was given. */
    server?: string;
    /** What the app's own requests get, by "<METHOD> <URL>". */
    network?: Record<string, { status?: number; body?: unknown }>;
    /** What earlier runs left in the app's storage. */
    storage?: Record<string, string>;
    /** What the update source answers, and how installing goes. */
    update?: { offer?: { version: string; notes: string }; checkError?: string; installError?: string };
    /** What earlier runs left in the settings file. */
    preset?: Record<string, unknown>;
    /** Leave the app on its first page, for a language other than English. */
    stay?: boolean;
    /** The Tauri shell had left its login entry behind. */
    legacyAutostart?: boolean;
  } = {}
) {
  const saved: string[] = [];
  const downloaded: string[] = [];
  const core = standInCore(restoring);
  Object.assign(core.settings, preset);
  const app = await open("../App.tsx", {
    width: 980,
    height: 760,
    platform,
    clock,
    urlScheme: link,
    network,
    storage,
    modules: {
      "clashnova-native": {
        ...core.module,
        ...(provider && { "Subscriptions.provider": async () => provider() }),
        "Desktop.serverAddress": async () => server,
        "Desktop.removeLegacyAutostart": async () => {
          core.calls.push("take over autostart");
          return legacyAutostart;
        },
        "Updates.check": async (_endpoint: string, _base: string, viaProxy: boolean) => {
          core.calls.push(`check updates ${viaProxy}`);
          if (update.checkError) throw new Error(update.checkError);
          return JSON.stringify(update.offer ?? null);
        },
        "Updates.download": async () => void core.calls.push("download update"),
        "Updates.install": async () => {
          core.calls.push("install update");
          if (update.installError) throw new Error(update.installError);
        },
        "Subscriptions.load": async () => (stored.length ? JSON.stringify(stored) : "null"),
        "Subscriptions.save": async (data: string) => void saved.push(data),
        "Subscriptions.fetch": async (url: string) => {
          downloaded.push(url);
          return { raw: body, userinfo: "upload=0; download=1048576; total=10485760; expire=4102444800" };
        },
      },
    },
  });
  // A link picks the page itself, and may open a dialog over the sidebar.
  if (!link && !stay) await app.press("Subscriptions");
  return { app, downloaded, core, list: () => JSON.parse(saved.at(-1) ?? "null") };
}
