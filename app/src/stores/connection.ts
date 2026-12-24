// Connecting and the choices that shape a connection (src/stores/connection.ts of the Tauri shell).
// The profile is built by the same function both shells call.
import { batch, signal } from "nsh";
import { msg, type MessageKey, type Text } from "../../../src/i18n/index.ts";
import type { ConnectionMode, Snapshot } from "../../../src/bridge/generated/bindings.ts";
import type { AppPolicy } from "../../../src/lib/app-policies.ts";
import type { CustomRuleSet } from "../../../src/lib/custom-rule-sets.ts";
import { activeChain, AUTOMATIC_NODE_ID, outboundTag, selectionPlan } from "../../../src/lib/automatic-selection.ts";
import { prepareConnection } from "../../../src/lib/connection-startup.ts";
import { restoreCrashConnection } from "../../../src/lib/crash-recovery.ts";
import { resolveProxyPort } from "../../../src/lib/port-conflict.ts";
import { buildProfileConfig, type RouteMode } from "../../../src/lib/profile-config.ts";
import type { Tone } from "../../../src/types/ui.ts";
import { t } from "../i18n.ts";
import { core, subscriptions, system } from "../native.ts";
import { announceNative, prepareNotifications } from "../services/notifications.ts";
import { showWindow } from "../services/window.ts";
import { addActivity } from "./activity.ts";
import { confirm } from "./confirmation.ts";
import {
  busy,
  cancelRequested,
  connected,
  connectionAction,
  connectionMode,
  connectionProgress,
  guardArmed,
  guardBlocking,
  networkSettings,
  phase,
} from "./core.ts";
import { customRuleSets, customRulesReady, persistCustomRules } from "./custom-rules.ts";
import {
  chain,
  chainActive,
  chainSummary,
  nodes,
  rawProfile,
  rememberSelection,
  selectedLatencyText,
  selectedNode,
  selectedNodeName,
  watchAutomaticSelection,
} from "./nodes.ts";
import { dismiss, notify } from "./notice.ts";
import { appPolicies } from "./policies.ts";
import { adBlock, chinaGeosite, routeMode, savePreferences } from "./preferences.ts";
import { refreshProxyDiagnostics } from "./settings.ts";
import { ensureTunService, refreshTunService, tunBusy } from "./tun.ts";

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Changes are announced once the app is up; restoring what was there before is not news. */
let announce = false;
export const startAnnouncing = () => {
  announce = true;
};

let lastMessage: Text = "";
/** The status line of the Tauri shell, which shows each change as a toast. */
export function setMessage(value: Text) {
  if (value === lastMessage) return;
  lastMessage = value;
  if (value) addActivity(value);
  const current = phase();
  if (
    announce &&
    value &&
    (connectionAction() !== "connect" || current === "CONNECTED") &&
    !["PREPARING", "CONNECTING", "RECONNECTING", "FAILED"].includes(current)
  )
    notify(value);
}

function showError(detail: Text) {
  lastMessage = detail;
  addActivity(detail, "WARN");
  notify(detail, "error");
}

let failureReported = false;
function reportConnectionFailure(detail: Text) {
  if (cancelRequested() || (typeof detail === "string" && detail.includes("connectCancelled"))) {
    failureReported = true;
    return;
  }
  // One failure is reported once, and a quick retry is reported again.
  if (failureReported) return;
  failureReported = true;
  notify(detail || "connectionError.unknown", "error");
}

// Time since this run first saw the connection up.
export const connectedSince = signal<number | null>(null);
const clock = signal(0);
let clockTimer: ReturnType<typeof setInterval> | undefined;

function trackDuration() {
  clearInterval(clockTimer);
  if (!connected()) return connectedSince.set(null);
  batch(() => {
    if (connectedSince() === null) connectedSince.set(Date.now());
    clock.set(Date.now());
  });
  clockTimer = setInterval(() => clock.set(Date.now()), 1000);
}

export function connectionDuration() {
  const since = connectedSince();
  if (since === null) return "";
  const total = Math.max(0, Math.floor((clock() - since) / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

const labels: Record<string, MessageKey> = {
  IDLE: "status.idle",
  PREPARING: "status.preparing",
  CONNECTING: "status.connecting",
  CONNECTED: "status.connected",
  RECONNECTING: "status.reconnecting",
  DISCONNECTING: "status.disconnecting",
  FAILED: "status.failed",
};
export const statusLabel = (): MessageKey => labels[phase()] ?? "status.unknown";

export const phaseTone = (): Tone => {
  if (connectionAction()) return "fair";
  if (phase() === "CONNECTED") return "good";
  if (phase() === "FAILED") return "bad";
  return phase() === "IDLE" ? "idle" : "fair";
};

/** The header's chip: state, then the node and its latency while connected. */
export function statusChipText() {
  if (connectionAction()) return t(connectionAction() === "connect" ? "status.connecting" : "status.disconnecting");
  return [
    t(statusLabel()),
    connected() && selectedNode() ? selectedNodeName() : "",
    connected() ? selectedLatencyText() : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// What the system is told about, for when the window is out of sight. A drop that reconnects is
// worth saying too, more so while the kill switch blocks the network.
function announcePhase(current: string, previous: string) {
  const body: MessageKey | "" =
    current === "CONNECTED"
      ? "notifications.proxyConnected"
      : current === "FAILED"
        ? "notifications.connectionFailed"
        : current === "RECONNECTING"
          ? guardBlocking()
            ? "notifications.guardBlocking"
            : "notifications.connectionDropped"
          : current === "IDLE" && previous !== "IDLE"
            ? "notifications.proxyDisconnected"
            : "";
  if (body)
    announceNative(
      t(body),
      current === "CONNECTED" ? "success" : current === "IDLE" ? "info" : "error",
      `connection:${current}`
    );
}

export function applySnapshot(snapshot: Snapshot) {
  if (snapshot.phase !== "FAILED") failureReported = false;
  const previous = phase();
  const changed = snapshot.phase !== previous;
  batch(() => {
    if (snapshot.phase === "CONNECTED" && snapshot.mode) connectionMode.set(snapshot.mode);
    phase.set(snapshot.phase);
    guardBlocking.set(snapshot.blocked === true);
    guardArmed.set(snapshot.guarded === true);
    if (["CONNECTED", "IDLE", "FAILED"].includes(snapshot.phase)) connectionProgress.set("");
  });
  if (changed) {
    trackDuration();
    watchAutomaticSelection();
    if (announce) announcePhase(snapshot.phase, previous);
  }
  setMessage(snapshot.phase === "CONNECTED" ? "status.ready" : snapshot.message);
  if (snapshot.phase === "FAILED") reportConnectionFailure(snapshot.message);
}

function configFor(customRules: CustomRuleSet[], hops: string[]) {
  const settings = networkSettings();
  if (!settings || !customRulesReady()) throw "error.preferencesNotSaved";
  return buildProfileConfig({
    raw: rawProfile(),
    external: true,
    routeMode: routeMode(),
    chinaGeosite: chinaGeosite(),
    adBlock: adBlock(),
    chain: hops,
    selectedNode: selectedNode(),
    nodes: nodes(),
    customRules,
    appPolicies: appPolicies(),
    allowLan: settings.allowLan,
    proxyPort: settings.proxyPort,
  });
}

/** The config the core should run for the current choices. */
export function profileConfig(customRules = customRuleSets()) {
  if (chain().length && activeChain(chain(), selectedNode()).length === 0) chain.set([]);
  return configFor(customRules, chain());
}

/** The same config for showing, which may be derived in a `computed`: it writes nothing. */
export const previewConfig = (customRules = customRuleSets()) =>
  configFor(customRules, activeChain(chain(), selectedNode()));

export async function reconcileConnectionError(error: unknown) {
  try {
    applySnapshot(await core.connection.state());
  } catch (stateError) {
    addActivity(msg("log.stateReadFailed", { error: reason(stateError) }), "WARN");
  }
  showError(reason(error));
}

// Re-applies a rebuilt profile without tearing the tunnel down: the backend swaps cores under the
// handover transaction of a mode switch, so nothing goes direct in between. False where the
// privileged service it needs is not there, and the caller restarts instead.
async function protectedReapply(next: string): Promise<boolean> {
  const mode = connectionMode();
  if (!connected() || mode === "manual") return false;
  try {
    await core.connection.setMode(mode, next);
  } catch (error) {
    const detail = reason(error);
    if (detail.includes("tunServiceNotInitialized")) return false;
    if (
      mode === "system" &&
      ["native.tunServiceNotInstalled", "native.tunCredentialsCorrupt", "native.tunServiceOutdated"].some(key =>
        detail.includes(key)
      )
    )
      return false;
    throw error;
  }
  applySnapshot(await core.connection.state());
  return true;
}

async function applyProfileConfig(next: string) {
  if (await protectedReapply(next)) return;
  const wasConnected = connected();
  if (wasConnected) applySnapshot(await core.connection.disconnect());
  await core.profile.save(next);
  if (wasConnected) applySnapshot(await core.connection.connect(connectionMode()));
}

const reapplyProfile = () => applyProfileConfig(profileConfig());

/** Saves the user's rule sets and applies them. A config the core refuses changes nothing, and one
 * that fails to apply is put back, on disk and in the running core. */
export async function commitCustomRuleSets(next: CustomRuleSet[]) {
  if (busy()) throw new Error("native.connectionBusy");
  const previous = customRuleSets();
  const previousConfig = rawProfile() ? profileConfig(previous) : "";
  const wasConnected = connected();
  busy.set(true);
  let committed = false;
  try {
    const config = rawProfile() ? profileConfig(next) : "";
    if (config) await subscriptions.validate(config);
    await persistCustomRules(next);
    committed = true;
    if (config) await applyProfileConfig(config);
  } catch (error) {
    if (committed) {
      // Restored apart, so a disk failure cannot keep the old connection from coming back.
      const failures: unknown[] = [error];
      try {
        await persistCustomRules(previous);
      } catch (restoreError) {
        failures.push(restoreError);
      }
      if (previousConfig) {
        try {
          applySnapshot(await core.connection.state());
          await applyProfileConfig(previousConfig);
          if (wasConnected && !connected()) applySnapshot(await core.connection.connect(connectionMode()));
        } catch (restoreError) {
          failures.push(restoreError);
        }
      }
      if (failures.length > 1) throw new Error(failures.map(reason).join("; "));
    }
    throw error;
  } finally {
    busy.set(false);
  }
}

/** A built-in rule set switched on or off; a running connection takes it at once. */
export async function setRuleToggle(key: "chinaGeosite" | "adBlock", value: boolean) {
  const flag = key === "chinaGeosite" ? chinaGeosite : adBlock;
  if (flag() === value || busy()) return;
  busy.set(true);
  flag.set(value);
  try {
    if (connected()) await reapplyProfile();
    savePreferences();
  } catch (error) {
    // The old rules are still running, so the switch follows them back.
    flag.set(!value);
    await reconcileConnectionError(error);
  } finally {
    busy.set(false);
  }
}

/** Flips the exit on the running core, keeping existing flows. False where the change is more than
 * a selector default, which needs the profile applied again. */
async function tryHotSwitchNode(): Promise<boolean> {
  if (!connected() || selectedNode() === AUTOMATIC_NODE_ID || chainActive()) return false;
  const config = JSON.parse(profileConfig());
  for (const change of selectionPlan(config, outboundTag(selectedNode(), true), true))
    await core.connection.selectNode(change.tag, change.selector);
  // So a core restart keeps this node; the switch itself already took effect.
  void core.profile
    .mirror(profileConfig())
    .catch(error => addActivity(msg("log.profileMirrorFailed", { error: reason(error) }), "WARN"));
  return true;
}

async function applySelectedNode(): Promise<boolean> {
  if (!rawProfile() || !selectedNode()) {
    setMessage("subscriptions.importFirst");
    return false;
  }
  const name =
    selectedNode() === AUTOMATIC_NODE_ID
      ? t("nodes.automatic")
      : nodes().find(node => node.id === selectedNode())?.name;
  if (!name) return false;
  try {
    let switched = false;
    try {
      switched = await tryHotSwitchNode();
    } catch {
      switched = false;
    }
    if (!switched) await reapplyProfile();
    setMessage(msg("nodes.switchedTo", { name }));
    addActivity(msg("log.nodeSwitched", { name }));
    return true;
  } catch (error) {
    await reconcileConnectionError(error);
    return false;
  }
}

export async function selectNode(id: string) {
  if (busy()) return;
  const usable =
    id === AUTOMATIC_NODE_ID
      ? nodes().some(node => node.agentOnline)
      : nodes().find(node => node.id === id)?.agentOnline;
  if (!usable) return setMessage("nodes.notReady");
  busy.set(true);
  const previousNode = selectedNode();
  const previousChain = chain();
  try {
    batch(() => {
      selectedNode.set(id);
      if (chain().length) chain.set([]);
    });
    if (await applySelectedNode()) rememberSelection();
    else
      batch(() => {
        selectedNode.set(previousNode);
        chain.set(previousChain);
      });
  } finally {
    watchAutomaticSelection();
    busy.set(false);
  }
}

/** Replaces the proxy chain (entry to exit) and applies it. */
export async function commitChain(ids: string[]) {
  if (busy()) return;
  busy.set(true);
  const previousNode = selectedNode();
  const previousChain = chain();
  try {
    batch(() => {
      if (ids.length >= 2) selectedNode.set(ids[ids.length - 1]);
      chain.set([...ids]);
    });
    if (!rawProfile() || (!chainActive() && !selectedNode())) return rememberSelection();
    try {
      await reapplyProfile();
      rememberSelection();
      setMessage(chainActive() ? "nodes.chainApplied" : "nodes.chainCleared");
      addActivity(chainActive() ? msg("log.chainApplied", { chain: chainSummary() }) : "log.chainCleared");
    } catch (error) {
      batch(() => {
        selectedNode.set(previousNode);
        chain.set(previousChain);
      });
      await reconcileConnectionError(error);
    }
  } finally {
    watchAutomaticSelection();
    busy.set(false);
  }
}

async function updateMode() {
  if (!rawProfile()) return core.connection.setMode(connectionMode());
  const wasConnected = connected();
  if (wasConnected) applySnapshot(await core.connection.disconnect());
  await core.connection.setMode(connectionMode());
  await core.profile.save(profileConfig());
  if (wasConnected) applySnapshot(await core.connection.connect(connectionMode()));
}

export async function setConnectionMode(value: ConnectionMode) {
  if (connectionMode() === value || busy() || tunBusy()) return;
  busy.set(true);
  const previous = connectionMode();
  // Switching live between system proxy and TUN is the backend's transaction: disconnecting first
  // would fall back to a direct connection.
  const protectedSwitch = connected() && previous !== "manual" && value !== "manual";
  try {
    if (value === "tun") await ensureTunService();
    if (protectedSwitch) {
      await core.connection.setMode(value, profileConfig());
      connectionMode.set(value);
      applySnapshot(await core.connection.state());
    } else {
      connectionMode.set(value);
      await updateMode();
    }
    savePreferences();
    addActivity(
      msg("log.connectionMode", {
        mode: value === "tun" ? "TUN" : msg(value === "manual" ? "settings.manualProxy" : "common.systemProxy"),
      })
    );
  } catch (error) {
    connectionMode.set(previous);
    // The unprotected path told the backend the new mode before connecting could fail.
    if (!protectedSwitch) await core.connection.setMode(previous).catch(() => {});
    await reconcileConnectionError(error);
  } finally {
    busy.set(false);
  }
}

export async function setRouteMode(value: RouteMode) {
  if (routeMode() === value || busy()) return;
  busy.set(true);
  const previous = routeMode();
  routeMode.set(value);
  try {
    if (connected()) await reapplyProfile();
    else await updateMode();
    savePreferences();
    addActivity(
      msg("log.routeMode", {
        mode: msg(value === "rule" ? "common.rule" : value === "global" ? "overview.global" : "connections.direct"),
      })
    );
  } catch (error) {
    routeMode.set(previous);
    await reconcileConnectionError(error);
  } finally {
    busy.set(false);
  }
}

/** Sets an application's routing policy in the saved profile and in the running core, which takes
 * it without restarting the tunnel (setAppPolicy of src/stores/settings.ts). */
export async function setAppPolicy(app: string, policy: AppPolicy) {
  if (!app || busy() || tunBusy()) throw new Error("native.connectionBusy");
  busy.set(true);
  try {
    const result = await core.network.setApplicationPolicy(app, policy);
    appPolicies.set(result.policies);
    return result;
  } catch (error) {
    await reconcileConnectionError(error);
    throw error;
  } finally {
    busy.set(false);
  }
}

/** Lifting the kill switch is disconnecting: the user chooses to be without the tunnel. */
export async function releaseGuard() {
  if (busy()) return;
  busy.set(true);
  try {
    applySnapshot(await core.connection.disconnect());
    dismiss();
  } catch (error) {
    showError(reason(error));
  } finally {
    busy.set(false);
  }
}

/** A second press while a connect is in flight. The backend sees the interrupt before it waits for
 * the core, which is what makes connecting cancellable. */
export async function cancelConnect() {
  if (cancelRequested()) return;
  batch(() => {
    cancelRequested.set(true);
    connectionProgress.set("status.disconnecting");
  });
  try {
    applySnapshot(await core.connection.disconnect());
  } catch {
    /* The cancelled connect reconciles the state itself. */
  }
}

export async function toggle() {
  if (busy()) {
    if (connectionAction() === "connect") await cancelConnect();
    return;
  }
  if (tunBusy()) return;
  const disconnecting = connected();
  if (!disconnecting) failureReported = false;
  batch(() => {
    cancelRequested.set(false);
    busy.set(true);
    connectionAction.set(disconnecting ? "disconnect" : "connect");
    connectionProgress.set(disconnecting ? "status.disconnecting" : "startup.preparing");
  });
  dismiss();
  try {
    if (!disconnecting) {
      await prepareConnection({
        prepareNotifications,
        ensureTunnel: async () => {
          if (connectionMode() === "tun") await ensureTunService();
        },
        saveProfile: () => core.profile.save(profileConfig()),
      });
      const free = await resolveProxyPort({
        inspect: () => core.network.inspectProxyPort(),
        release: token => core.network.releaseProxyPort(token),
        // A connect from the tray or a shortcut may find the window hidden.
        confirm: conflict => {
          showWindow();
          return confirm({
            title: "confirmation.portTitle",
            body: msg("confirmation.portBody", { port: conflict.port }),
            confirmLabel: "confirmation.portRelease",
            danger: true,
            details: conflict.listeners.map(process => `${process.name} · PID ${process.pid}`),
          });
        },
      });
      if (!free || cancelRequested()) return;
    }
    applySnapshot(disconnecting ? await core.connection.disconnect() : await core.connection.connect(connectionMode()));
    addActivity(msg("log.connectionState", { state: msg(statusLabel()) }));
  } catch (error) {
    const detail = reason(error);
    try {
      applySnapshot(await core.connection.state());
    } catch {
      /* The original error stays on screen. */
    }
    // A cancelled connect is the user's own doing.
    if (!cancelRequested() && !detail.includes("connectCancelled")) {
      if (!disconnecting && !connected()) {
        reportConnectionFailure(detail);
        lastMessage = detail;
      } else showError(detail);
    }
  } finally {
    batch(() => {
      connectionAction.set(null);
      connectionProgress.set("");
      cancelRequested.set(false);
      busy.set(false);
    });
    void refreshProxyDiagnostics();
  }
}

/** Follows the core from here on and reads where it stands. Listeners come first, so a later
 * failure cannot leave the page without live state. */
export async function followConnection() {
  await system.start();
  await core.connection.onState(applySnapshot);
  await core.connection.onProgress(stage => connectionProgress.set(stage));
  applySnapshot(await core.connection.state());
  networkSettings.set(await core.network.loadSettings());
}

/** Tells the core the mode that was chosen last time. */
export const restoreMode = () => core.connection.setMode(connectionMode());

/** Reconnects once after the supervisor restarted the app following a crash. */
export async function recoverFromCrash() {
  if (busy()) return;
  // Held across the wait for the old network service session, so that nothing else can start a
  // second tunnel meanwhile.
  busy.set(true);
  try {
    await restoreCrashConnection({
      requested: () => system.takeCrashRecovery(),
      canConnect: () => Boolean(rawProfile() && selectedNode() && !connected()),
      tun: connectionMode() === "tun",
      tunReady: async () => (await refreshTunService()).ready,
      connect: async () => {
        await core.profile.save(profileConfig());
        applySnapshot(await core.connection.connect(connectionMode()));
        addActivity(msg("log.connectionState", { state: msg(statusLabel()) }));
      },
      report: key => setMessage(key),
    });
  } catch (error) {
    await reconcileConnectionError(error);
  } finally {
    busy.set(false);
  }
}
