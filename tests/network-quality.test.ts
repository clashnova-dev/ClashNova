import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latencyStats, maskIp, qualityScores, type QualityResult } from '../src/lib/network-quality.ts';
const result = (patch: Partial<QualityResult> = {}): QualityResult => ({ nodeId: 'qa', name: 'QA', checkedAt: '', samples: [], services: [], download: null, upload: null, ...patch });
test('untested and partial samples never produce a full connection or overall score', () => {
  assert.equal(qualityScores(undefined, 28).overall, null);
  assert.equal(qualityScores(result({ samples: [10] }), 28).connection, null);
  assert.equal(qualityScores(result({ samples: [10, 10, 10] }), 28).overall, null);
});
test('latency jitter and failure rate describe independent HTTP observations', () => {
  assert.deepEqual(latencyStats([10, 20, 30]), { latency: 20, jitter: 10, failure: 0, count: 3 });
  assert.deepEqual(latencyStats([10, null, 30]), { latency: 20, jitter: null, failure: 1 / 3 * 100, count: 3 });
  assert.equal(qualityScores(result({ samples: [null, null, null] }), 28).connection, 0);
  assert.equal(latencyStats([NaN, -2, Infinity]).latency, null);
});
test('unknown services cannot complete coverage; duplicates cannot inflate it', () => {
  const r = result({ samples: [10, 10, 10], services: [
    { serviceId: 'a', status: 'available', region: '' },
    { serviceId: 'a', status: 'available', region: '' },
    { serviceId: 'b', status: 'unknown', region: '' },
  ] });
  assert.equal(qualityScores(r, 2).observed, 1);
  assert.equal(qualityScores(r, 2).overall, null);
  r.services[2].status = 'partial';
  assert.equal(qualityScores(r, 2).availability, 75);
  assert.equal(qualityScores(r, 2).overall, 90);
});
test('all unavailable services score zero rather than being omitted', () => {
  assert.equal(qualityScores(result({ services: [{ serviceId: 'a', status: 'unreachable', region: '' }] }), 1).availability, 0);
});
test('report IP masking covers IPv4 IPv6 and empty data', () => {
  assert.equal(maskIp('203.0.113.28'), '203.***.***.28');
  assert.equal(maskIp('2001:db8:abcd::1234'), '2001:••••:••••');
  assert.equal(maskIp(''), '—');
});
