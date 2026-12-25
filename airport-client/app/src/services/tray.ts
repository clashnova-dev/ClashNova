// The menu bar or notification area icon and its menu (src-tauri/src/tray.rs of the Tauri shell).
// Windows' notification area shows no text there; components/SpeedWindow.tsx covers that.
import { platform, signal } from "nsh";
import type { MenuItem, TrayOptions } from "nsh/desktop";
import { AUTOMATIC_NODE_ID } from "../../../src/lib/automatic-selection.ts";
import colorOff from "../assets/tray/color-off.png";
import colorOn from "../assets/tray/color-on.png";
import macOff from "../assets/tray/mac-off.svg";
import macOn from "../assets/tray/mac-on.svg";
import { t } from "../i18n.ts";
import { system } from "../native.ts";
import { selectNode, setConnectionMode, setRouteMode, toggle } from "../stores/connection.ts";
import { busy, connected, connectionAction, connectionMode, phase } from "../stores/core.ts";
import { openTab, type Tab } from "../stores/navigation.ts";
import { nodes, rawProfile, selectedNode, selectedNodeName } from "../stores/nodes.ts";
import { routeMode, showTraySpeed } from "../stores/preferences.ts";
import { activeProfile } from "../stores/subscriptions.ts";
import { quit, showWindow } from "./window.ts";

const rates = signal("");
export const followSpeed = () => system.onSpeed(label => rates.set(label));

export async function trayAction(action: string) {
  if (busy()) {
    // Disconnect doubles as cancelling the connect in flight.
    if ((action === "disconnect" || action === "toggle-connection") && connectionAction() === "connect") await toggle();
    return;
  }
  if (action === "toggle-connection" && rawProfile() && selectedNode()) await toggle();
  else if (action === "toggle-route") await setRouteMode(routeMode() === "rule" ? "global" : "rule");
  else if (action === "connect" && !connected() && rawProfile()) await toggle();
  else if (action === "disconnect") {
    if (connected()) await toggle();
  } else if (action === "system" || action === "tun")
    await setConnectionMode(action === connectionMode() ? "manual" : action);
  else if (action.startsWith("select-node:")) await selectNode(action.slice("select-node:".length));
  else if (action === "rule" || action === "global" || action === "direct") await setRouteMode(action);
}

function open(page: Tab) {
  openTab(page);
  showWindow();
}

const separator: MenuItem = { type: "separator" };
const shortened = (value: string, length: number) => [...value].slice(0, length).join("");

export function trayOptions(): TrayOptions {
  const current = phase();
  const occupied = busy();
  const status = `ClashNova · ${t(
    current === "CONNECTED"
      ? "tray.connected"
      : current === "RECONNECTING"
        ? "status.reconnecting"
        : current === "FAILED"
          ? "tray.failed"
          : "tray.idle"
  )}`;
  const speed = showTraySpeed() ? rates() || "↑ —  ↓ —" : "";
  const list = nodes().length
    ? [
        { id: AUTOMATIC_NODE_ID, name: t("nodes.automatic"), enabled: nodes().some(node => node.agentOnline) },
        ...nodes().map(node => ({ id: node.id, name: node.name, enabled: node.agentOnline })),
      ]
    : [];
  const ready = !!rawProfile() && !!selectedNode();
  const profile = activeProfile()?.name || t(rawProfile() ? "subscriptions.generic" : "overview.noActiveSubscription");
  const act = (action: string) => () => void trayAction(action);
  const check = (action: string, label: string, checked: boolean): MenuItem => ({
    label,
    checked,
    disabled: occupied,
    onSelect: act(action),
  });
  const on = current === "CONNECTED";
  return {
    icon: platform.os === "macos" ? (on ? macOn : macOff) : on ? colorOn : colorOff,
    tooltip: speed ? `${status}\n${speed}` : status,
    // Windows' notification area has no room for text.
    title: speed && platform.os !== "windows" ? [{ text: speed }] : undefined,
    onClick: showWindow,
    menu: [
      { label: t("tray.open"), onSelect: showWindow },
      separator,
      check("system", t("tray.system"), connectionMode() === "system"),
      check("tun", t("tray.tun"), connectionMode() === "tun"),
      separator,
      { label: t("tray.routeTitle"), disabled: true },
      check("rule", t("tray.rule"), routeMode() === "rule"),
      check("global", t("tray.global"), routeMode() === "global"),
      check("direct", t("connections.direct"), routeMode() === "direct"),
      separator,
      { label: `${t("tray.profile")} · ${shortened(profile, 40)}`, disabled: true },
      {
        label: `${t("tray.nodeList")} · ${shortened(selectedNodeName(), 28)}`,
        disabled: !list.length || occupied,
        submenu: list.map(node => ({
          label: node.name,
          checked: node.id === selectedNode(),
          disabled: !node.enabled || occupied,
          onSelect: act(`select-node:${node.id}`),
        })),
      },
      separator,
      speed ? { label: speed, disabled: true } : null,
      { label: status, disabled: true },
      {
        label: t("tray.connect"),
        disabled: !(ready && !occupied && (current === "IDLE" || current === "FAILED")),
        onSelect: act("connect"),
      },
      {
        label: t("tray.disconnect"),
        disabled: !((connected() && !occupied) || current === "PREPARING" || current === "CONNECTING"),
        onSelect: act("disconnect"),
      },
      separator,
      {
        label: t("tray.more"),
        submenu: [
          { label: t("tray.subscriptions"), onSelect: () => open("sub") },
          { label: t("tray.settings"), onSelect: () => open("settings") },
          { label: t("tray.help"), onSelect: () => open("help") },
        ],
      },
      separator,
      { label: t("tray.quit"), onSelect: () => void quit() },
    ],
  };
}
