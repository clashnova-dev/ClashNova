import assert from "node:assert/strict";
import test from "node:test";
import { throttleLatest } from "../src/bridge/transport/transport.ts";
import { BridgeError, BridgeErrorCode, isBridgeError, unsupported } from "../src/bridge/contracts/errors.ts";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("throttleLatest fires the leading value immediately", () => {
  const seen: number[] = [];
  const t = throttleLatest<number>(v => seen.push(v), 50);
  t.run(1);
  assert.deepEqual(seen, [1]);
});

test("throttleLatest coalesces bursts but always delivers the last value (末帧必达)", async () => {
  const seen: number[] = [];
  const t = throttleLatest<number>(v => seen.push(v), 50);
  t.run(1); // leading
  t.run(2); // coalesced
  t.run(3); // coalesced, becomes the trailing value
  await sleep(90);
  assert.deepEqual(seen, [1, 3]);
});

test("throttleLatest cancel drops the pending trailing frame and clears the timer", async () => {
  const seen: number[] = [];
  const t = throttleLatest<number>(v => seen.push(v), 50);
  t.run(1); // leading
  t.run(2); // pending
  t.cancel();
  await sleep(90);
  assert.deepEqual(seen, [1]);
});

test("unsupported() carries a stable code and the i18n key as message", () => {
  const error = unsupported("preview.probeNeedsDesktop");
  assert.ok(error instanceof Error);
  assert.ok(isBridgeError(error));
  assert.equal(error.code, BridgeErrorCode.Unsupported);
  assert.equal(error.message, "preview.probeNeedsDesktop");
  assert.equal(error.i18nKey, "preview.probeNeedsDesktop");
});

test("BridgeError defaults i18nKey to the message and keeps the cause", () => {
  const cause = new Error("boom");
  const error = new BridgeError(BridgeErrorCode.Transport, "transport.failed", { cause });
  assert.equal(error.i18nKey, "transport.failed");
  assert.equal(error.cause, cause);
  assert.equal(isBridgeError(new Error("plain")), false);
});
