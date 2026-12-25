// The sidebar's entries, in the order and with the labels of src/stores/ui.ts.
import { signal, type ScrollRef } from "nsh";
import type { MessageKey } from "../../../src/i18n/index.ts";
import type { IconName } from "../ui/Icon.tsx";
import { pending } from "./confirmation.ts";

/** `help` is reached from the settings page and the tray, not from the sidebar. */
export type Tab = "home" | "nodes" | "sub" | "connections" | "logs" | "network" | "lan" | "settings" | "help";

export const navigation: { key: Tab; label: MessageKey; icon: IconName }[] = [
  { key: "home", label: "nav.overview", icon: "house" },
  { key: "nodes", label: "nav.nodes", icon: "layers" },
  { key: "sub", label: "nav.subscriptions", icon: "rss" },
  { key: "connections", label: "nav.connections", icon: "network" },
  { key: "logs", label: "nav.logs", icon: "scrollText" },
  { key: "network", label: "nav.networkCheck", icon: "radar" },
  { key: "lan", label: "nav.lanTransfer", icon: "navShare" },
  { key: "settings", label: "nav.settings", icon: "settings" },
];

export const tab = signal<Tab>("home");

/** The scrolling page's view, for a page that starts over at the top. */
let pageScroll: ScrollRef | undefined;
export const keepPageScroll = (node: ScrollRef) => (pageScroll = node);
export const scrollPageToTop = () => pageScroll?.scrollTo({ y: 0 });

/** Moves to a page, as the Vue store does: a question left open is answered no, and the new page
 * starts at the top. */
export function openTab(next: Tab) {
  if (next === tab()) return;
  pending()?.settle(false);
  tab.set(next);
  scrollPageToTop();
}
