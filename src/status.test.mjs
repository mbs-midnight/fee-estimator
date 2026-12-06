import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banner, dataAsOf, STALE_DAYS } from './status.js';

const params = { height: 3758107, timestamp: '2026-12-05T23:22:24.000Z' };
const now = Date.parse('2026-12-10T12:00:00Z');
const hb = (o) => ({ checkedAt: '2026-12-10T05:00:00Z', status: 'ok', lastOkAt: '2026-12-10T05:00:00Z', lastOkTip: { height: 3790000 }, ...o });

test('ok and recent: no banner; data as of the last good check', () => {
  assert.equal(banner(hb({}), params, now), null);
  assert.deepEqual(dataAsOf(hb({}), params), { time: '2026-12-10T05:00:00Z', height: 3790000, verified: true });
});

test('no heartbeat (fetch failed): no banner, falls back to the built-in snapshot', () => {
  assert.equal(banner(null, params, now), null);
  assert.equal(dataAsOf(null, params).height, 3758107);
});

test('source_unavailable shows at once, with the outage date and the data date', () => {
  const b = banner(hb({ status: 'source_unavailable', failingSince: '2027-01-31T05:00:00Z', lastOkAt: '2027-01-30T05:00:00Z' }), params, Date.parse('2027-01-31T06:00:00Z'));
  assert.equal(b.kind, 'source_unavailable');
  assert.match(b.text, /went offline on 31 Jan 2027\. Figures are from 30 Jan 2027; the DUST mechanics haven’t changed/);
});

test('schema_mismatch and upgrade_detected show at once', () => {
  assert.equal(banner(hb({ status: 'schema_mismatch', failingSince: '2026-12-10T05:00:00Z' }), params, now).kind, 'schema_mismatch');
  assert.equal(banner(hb({ status: 'upgrade_detected', failingSince: '2026-12-10T05:00:00Z' }), params, now).kind, 'upgrade_detected');
});

test('gate_failed or unclassified: banner only after the stale window', () => {
  assert.equal(banner(hb({ status: 'gate_failed' }), params, now), null);
  const old = hb({ status: 'error', lastOkAt: '2026-12-06T05:00:00Z' });
  assert.equal(banner(old, params, now).kind, 'stale');
  assert.equal(STALE_DAYS, 3);
});
