import assert from 'node:assert/strict';
import test from 'node:test';
import { bindConnectionWatch } from '../src/lib/connection-watch.ts';

test('connection watch follows visibility, orders updates and reports IPC rejection', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const calls: Array<{kind: string; on: boolean; ticket: number}> = [];
  const errors: unknown[] = [];
  const document = Object.assign(new EventTarget(), { hidden: false });
  let reject = false;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_INTERNALS__: { invoke: async (command: string, args: {kind: string; on: boolean; ticket: number}) => {
      assert.equal(command, 'set_connection_watch'); calls.push(args);
      if (reject) throw new Error('permission denied');
    } },
  } });
  // Preload the module so one event-loop turn settles each async invoke.
  await import('@tauri-apps/api/core');
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const watch = bindConnectionWatch('details', error => errors.push(error));
  try {
    watch.start(); await settle();
    document.hidden = true; document.dispatchEvent(new Event('visibilitychange')); await settle();
    document.hidden = false; reject = true; document.dispatchEvent(new Event('visibilitychange')); await settle();
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /permission denied/);
    reject = false; watch.stop(); await settle();
    document.dispatchEvent(new Event('visibilitychange')); await settle();
    assert.deepEqual(calls.map(call => call.on), [true, false, true, false]);
    assert.ok(calls.every((call, i) => !i || call.ticket > calls[i - 1].ticket));
  } finally {
    watch.stop(); await settle();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
