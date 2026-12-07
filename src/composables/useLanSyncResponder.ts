import { onMounted, onBeforeUnmount } from "vue";
import { confirmation } from "../lib/confirmation";
import { msg } from "../i18n";
import { useConnectionStore } from "../stores/connection";
import { useI18nStore } from "../stores/i18n";
import { useSubscriptionsStore } from "../stores/subscriptions";
import { notifications } from "../lib/notifications";
import type { LanPairRequest } from "../lib/lan-transfer";

// The side being pulled from: it listens globally for a config-pull request, asks the user through
// the shared confirmation dialog, and on acceptance passes this machine's config payload back.
// Undecided after 30s it cancels itself, the same timeout as the backend's decide_sync.
// It establishes no pairing and builds no dialog of its own, reusing ConfirmationHost instead.
export function useLanSyncResponder() {
  const { bridge } = useConnectionStore();
  const subs = useSubscriptionsStore();
  let stop: (() => void) | null = null;
  let disposed = false;

  async function onRequest(req: LanPairRequest) {
    if (disposed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const dialog = confirmation.requestOwned({
      title: "lan.syncReqTitle",
      body: msg("lan.syncReqBody", { alias: req.peerAlias }),
      confirmLabel: "common.allow",
      details: ["lan.syncReqHint"],
    });
    const approved = await Promise.race<boolean>([
      dialog.result,
      new Promise<boolean>(resolve => (timer = setTimeout(() => resolve(false), 30_000))),
    ]);
    if (timer) clearTimeout(timer);
    // When the timeout wins, THIS request's dialog may still be open: close it. `dialog.cancel`
    // settles only the dialog this request opened, never one the user is looking at for
    // something else (port release, network settings…).
    if (!approved) dialog.cancel();
    try {
      const b = await bridge();
      if (approved) await b.lan.respondSync(req.requestId, true, subs.buildLanSyncPayload());
      else await b.lan.respondSync(req.requestId, false, "");
    } catch (e) {
      // Backend errors arrive as i18n keys (e.g. "native.lanError"); the toast renders its
      // body verbatim, so translate here.
      notifications.show({
        body: useI18nStore().tx(e instanceof Error ? e.message : String(e)),
        kind: "error",
        native: false,
      });
    }
  }

  onMounted(async () => {
    const b = await bridge();
    const unlisten = await b.lan.onSync(req => void onRequest(req));
    if (disposed) unlisten?.();
    else stop = unlisten ?? null;
  });
  onBeforeUnmount(() => {
    disposed = true;
    stop?.();
  });
}
