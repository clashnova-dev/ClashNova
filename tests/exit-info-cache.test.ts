import assert from 'node:assert/strict';
import test from 'node:test';
import { cachedExitInfo, refreshExitInfo, invalidateExitInfoRequest, type ExitInfo } from '../src/lib/exit-info-cache.ts';
const info = (ip: string): ExitInfo => ({ ip, country: 'SG', viaProxy: true, checkedAt: '2026-11-29T00:00:00Z', source: 'test' });

test('refresh keeps old information until success and preserves it on failure', async () => {
  const old = await refreshExitInfo('retain', async () => info('203.0.113.1'));
  let finish!: (value: ExitInfo) => void;
  const request = refreshExitInfo('retain', () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  assert.equal(cachedExitInfo('retain'), old);
  finish(info('203.0.113.2'));
  await request;
  assert.equal(cachedExitInfo('retain')?.ip, '203.0.113.2');
  await assert.rejects(refreshExitInfo('retain', async () => { throw new Error('timeout'); }));
  assert.equal(cachedExitInfo('retain')?.ip, '203.0.113.2');
});

test('same-route requests coalesce while different routes remain isolated', async () => {
  let calls = 0;
  const first = refreshExitInfo('node-a', async () => { calls++; return info('203.0.113.3'); });
  const second = refreshExitInfo('node-a', async () => { calls++; return info('203.0.113.4'); });
  assert.equal(first, second);
  await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(cachedExitInfo('node-b'), null);
  await refreshExitInfo('node-b', async () => info('203.0.113.5'));
  assert.equal(cachedExitInfo('node-a')?.ip, '203.0.113.3');
  assert.equal(cachedExitInfo('node-b')?.ip, '203.0.113.5');
});

test('cache size is bounded and an evicted route can be refreshed', async () => {
  for (let i = 0; i < 17; i++) await refreshExitInfo(`bounded-${i}`, async () => info('203.0.113.6'));
  assert.equal(cachedExitInfo('bounded-0'), null);
  assert.ok(cachedExitInfo('bounded-16'));
  await refreshExitInfo('bounded-0', async () => info('203.0.113.7'));
  assert.equal(cachedExitInfo('bounded-0')?.ip, '203.0.113.7');
});


test('a request from before a switch cannot overwrite or clear the new request', async () => {
  let oldFinish!: (value: ExitInfo) => void;
  let newFinish!: (value: ExitInfo) => void;
  const old = refreshExitInfo('switch', () => new Promise(resolve => { oldFinish = resolve; }));
  const rejected = assert.rejects(old, /networkChanged/);
  await Promise.resolve();
  invalidateExitInfoRequest('switch');
  const fresh = refreshExitInfo('switch', () => new Promise(resolve => { newFinish = resolve; }));
  await Promise.resolve();
  oldFinish(info('203.0.113.10'));
  await rejected;
  assert.equal(cachedExitInfo('switch'), null);
  assert.equal(refreshExitInfo('switch', async () => info('203.0.113.12')), fresh);
  newFinish(info('203.0.113.11'));
  await fresh;
  assert.equal(cachedExitInfo('switch')?.ip, '203.0.113.11');
});
