// The side being pulled from (composables/useLanSyncResponder.ts): asks before this machine's
// subscriptions go to another one. Left unanswered it refuses after 30s, as the backend does.
import { msg } from "../../../src/i18n/index.ts";
import type { LanPairRequest } from "../../../src/lib/lan-transfer.ts";
import { core } from "../native.ts";
import { confirmOwned } from "../stores/confirmation.ts";
import { notify } from "../stores/notice.ts";
import { buildLanSyncPayload } from "../stores/subscriptions.ts";

async function answer(request: LanPairRequest) {
  const dialog = confirmOwned({
    title: "lan.syncReqTitle",
    body: msg("lan.syncReqBody", { alias: request.peerAlias }),
    confirmLabel: "common.allow",
    details: ["lan.syncReqHint"],
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const approved = await Promise.race([
    dialog.result,
    new Promise<boolean>(resolve => (timer = setTimeout(() => resolve(false), 30_000))),
  ]);
  clearTimeout(timer);
  // Closes this request's dialog if the time ran out, never one asking about something else.
  if (!approved) dialog.cancel();
  try {
    await core.lan.respondSync(request.requestId, approved, approved ? buildLanSyncPayload() : "");
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
  }
}

/** Starts the receiver, as the app does at launch, and answers pull requests from then on. */
export async function startLan() {
  await core.lan.onSync(request => void answer(request));
  await core.lan.start();
}
