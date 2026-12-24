// clashnova://, clash:// and clashmeta:// links (the Tauri shell's acceptDeepLinks): some only open
// a page; an import waits for the user's say-so first.
import { computed, signal } from "nsh";
import type { Text } from "../../../src/i18n/index.ts";
import { parseDeepLink, redeemedSubscription } from "../../../src/lib/deep-link.ts";
import { t } from "../i18n.ts";
import { showWindow } from "../services/window.ts";
import { api, server } from "./account.ts";
import { busy } from "./core.ts";
import { openTab } from "./navigation.ts";
import { notify } from "./notice.ts";
import { addProfile } from "./subscriptions.ts";

export const importRequest = signal<{ code: string } | { url: string; name: string } | null>(null);
export const importError = signal<Text>("");

/** What a link is about to import, to be shown before the user agrees: its name and its host. */
export const importTarget = computed(() => {
  const request = importRequest();
  if (!request || !("url" in request)) return null;
  let host = request.url;
  try {
    host = new URL(request.url).host;
  } catch {
    /* Falls back to the whole address. */
  }
  return { name: request.name, host };
});

/** Anyone can make such a link: `parseDeepLink` decides what, if anything, it may ask for. */
export function openLink(raw: string) {
  showWindow();
  const link = parseDeepLink(raw);
  if (!link || link.kind === "open") return;
  if (link.kind === "nodes" || link.kind === "settings") openTab(link.kind);
  else if (link.kind === "connect") openTab("connections");
  else if (link.kind === "rejected") notify("deepLink.rejected", "error");
  else {
    importError.set("");
    openTab("sub");
    importRequest.set(link.kind === "import" ? { code: link.code } : { url: link.url, name: link.name });
  }
}

export function dismissImport() {
  if (busy()) return;
  importRequest.set(null);
  importError.set("");
}

/** The subscription behind a one-time import code, asked of the account server. */
async function redeem(code: string) {
  busy.set(true);
  try {
    const answer = await api("/api/v1/app/subscription-import-codes/redeem", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
    const subscription = redeemedSubscription(answer);
    if (!subscription) throw new Error("deepLink.importFailed");
    return subscription;
  } finally {
    busy.set(false);
  }
}

export async function confirmImport() {
  const request = importRequest();
  if (!request || busy()) return;
  if (!("url" in request) && !server()) return importError.set("error.noServer");
  importError.set("");
  try {
    const source = "url" in request ? request : await redeem(request.code);
    const added = await addProfile(
      { name: source.name || t("deepLink.importedName"), url: source.url, file: null, autoUpdateHours: 0 },
      // The user has just agreed here, so a running connection is not asked about again.
      { confirmed: true }
    );
    if (!added) throw new Error("deepLink.importFailed");
  } catch {
    notify("deepLink.importFailed", "error");
  } finally {
    importRequest.set(null);
  }
}
