import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latencyStats, maskIp, qualityScores, type QualityResult } from '../src/lib/network-quality.ts';
const result = (patch: Partial<QualityResult> = {}): QualityResult => ({ nodeId: 'qa', name: 'QA', checkedAt: '', samples: [], services: [], download: null, upload: null, ...patch });
test('only a completed network test produces a quality score, without requiring service checks', () => {
  assert.equal(qualityScores(undefined).overall, null);
  assert.equal(qualityScores(result({ samples: [10] })).overall, null);
  assert.equal(qualityScores(result({ samples: [10, 10, 10] })).overall, 100);
  assert.equal(qualityScores(result({ samples: [100, 100, 100] })).overall, 95);
});
test('latency jitter and failure rate describe independent HTTP observations', () => {
  assert.deepEqual(latencyStats([10, 20, 30]), { latency: 20, jitter: 10, failure: 0, count: 3 });
  assert.deepEqual(latencyStats([10, null, 30]), { latency: 20, jitter: null, failure: 1 / 3 * 100, count: 3 });
  assert.equal(qualityScores(result({ samples: [null, null, null] })).overall, 0);
  assert.equal(latencyStats([NaN, -2, Infinity]).latency, null);
});
test('failed requests cap the whole score instead of being masked by one fast response', () => {
  assert.equal(qualityScores(result({ samples: [10, null, null] })).overall, 27);
  assert.equal(qualityScores(result({ samples: [10, 10, null] })).overall, 66);
  assert.equal(qualityScores(result({ samples: [10, null, 10] })).overall, 53);
  assert.equal(qualityScores(result({ samples: [NaN, -2, Infinity] })).overall, 0);
});
test('higher latency or jitter cannot improve a fully observed score', () => {
  const stable = qualityScores(result({ samples: [100, 100, 100] })).overall!;
  assert(qualityScores(result({ samples: [200, 200, 200] })).overall! < stable);
  assert(qualityScores(result({ samples: [50, 100, 150] })).overall! < stable);
});
test('independent service checks and old service results do not change the network score', () => {
  const r = result({ samples: [100, 100, 100] });
  const score = qualityScores(r).overall;
  for (const status of ['available', 'partial', 'unknown', 'unreachable', 'region_blocked'] as const) {
    r.services = [{ serviceId: 'a', status, region: '' }];
    assert.equal(qualityScores(r).overall, score);
  }
  assert.equal(qualityScores(result({ services: r.services })).overall, null);
});
test('unknown services stay out of availability; duplicates cannot inflate it', () => {
  const r = result({ services: [
    { serviceId: 'a', status: 'available', region: '' },
    { serviceId: 'a', status: 'available', region: '' },
    { serviceId: 'b', status: 'unknown', region: '' },
  ] });
  assert.equal(qualityScores(r).observed, 1);
  r.services[2].status = 'partial';
  assert.equal(qualityScores(r).availability, 75);
  assert.equal(qualityScores(result({ services: [{ serviceId: 'a', status: 'unreachable', region: '' }] })).availability, 0);
});
test('report IP masking covers IPv4 IPv6 and empty data', () => {
  assert.equal(maskIp('203.0.113.28'), '203.***.***.28');
  assert.equal(maskIp('2001:db8:abcd::1234'), '2001:••••:••••');
  assert.equal(maskIp(''), '—');
});
