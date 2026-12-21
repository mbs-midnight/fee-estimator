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

test('upgrade_detected says network (not ledger), with the protocol version and the figures date', () => {
  const b = banner(hb({ status: 'upgrade_detected', failingSince: '2026-12-11T21:59:37Z', lastOkAt: '2026-12-10T20:55:41Z',
    upgrade: { from: 2001100, to: 2001300, height: 3843283 } }), params, Date.parse('2026-12-21T12:00:00Z'));
  assert.equal(b.text, 'Midnight’s network was upgraded (protocol version 2001300) around 11 Dec 2026. Figures are from 10 Dec 2026, from before the upgrade, and may no longer match what the network charges.');
  assert.doesNotMatch(b.text, /ledger/i);
  // Heartbeats written before the upgrade field: the version comes from detail.
  const old = banner(hb({ status: 'upgrade_detected', failingSince: '2026-12-11T21:59:37Z', detail: 'protocolVersion changed from 2001100 to 2001300 (block 3971167)' }), params, now);
  assert.match(old.text, /^Midnight’s network was upgraded \(protocol version 2001300\) around 11 Dec 2026\. Figures are from /);
  // Parameters that stop decoding carry no version: no parenthesis.
  const dec = banner(hb({ status: 'upgrade_detected', failingSince: '2026-12-11T21:59:37Z', detail: "ledgerParameters at block 1 don't decode" }), params, now);
  assert.match(dec.text, /^Midnight’s network was upgraded around 11 Dec 2026\. Figures are from /);
});

test('gate_failed or unclassified: banner only after the stale window', () => {
  assert.equal(banner(hb({ status: 'gate_failed' }), params, now), null);
  const old = hb({ status: 'error', lastOkAt: '2026-12-06T05:00:00Z' });
  assert.equal(banner(old, params, now).kind, 'stale');
  assert.equal(STALE_DAYS, 3);
});

import { stampText, calibrationLine } from './status.js';

test('stamp: no heartbeat falls back to the build stamp without comment; separators always spaced', () => {
  const none = stampText(null, params, 'price at min_block_price', now);
  assert.equal(none, 'Ledger 9 · data as of 5 Dec 2026 · block 3,758,107 · refreshed daily · price at min_block_price');
  assert.doesNotMatch(none, /unavailable|checking/);
  const withHb = stampText(hb({}), params, 'price at min_block_price', now);
  assert.match(withHb, /data as of 10 Dec 2026 · block 3,790,000 · refreshed daily · last checked 7 h ago · price/);
  assert.doesNotMatch(withHb, /\S·|·\S/, 'every · has a space on both sides');
});

test('calibration line: from presets.json, latest refresh and its window', () => {
  const P = { generatedAt: '2026-12-06T00:00:00Z', counts: { range: [3740181, 3758180] }, presets: [
    { source: { net: 'mainnet' }, status: { state: 'measured', updatedAt: '2026-12-06T00:00:00Z', window: [3740181, 3758180] } },
    { source: { net: 'mainnet' }, status: { state: 'measured', updatedAt: '2026-12-14T05:17:00Z', window: [3800000, 3805999] } },
    { source: { net: 'mainnet' }, status: { state: 'carried', updatedAt: '2026-12-06T00:00:00Z' } },
    { source: { net: 'preprod' }, status: {} },
  ] };
  assert.equal(calibrationLine(P), 'Fees modeled from 3 measured mainnet transaction shapes, last refreshed 14 Dec 2026 (blocks 3,800,000–3,805,999); each checked against the fee mainnet charged.');
  assert.doesNotMatch(calibrationLine(P), /carried/);
});

import { UNCONFIRMED_DAYS } from './status.js';

test('backstop: no heartbeat + build stamp older than 30 days shows the soft banner', () => {
  const later = Date.parse(params.timestamp) + (UNCONFIRMED_DAYS + 1) * 86400000;
  const b = banner(null, params, later);
  assert.equal(b.kind, 'unconfirmed');
  assert.equal(b.text, 'Couldn’t confirm these figures are current. Parameters were last updated 5 Dec 2026.');
});

test('backstop: no heartbeat + recent build stamp shows nothing; still loading shows nothing', () => {
  assert.equal(banner(null, params, Date.parse(params.timestamp) + (UNCONFIRMED_DAYS - 1) * 86400000), null);
  assert.equal(banner(undefined, params, Date.parse(params.timestamp) + 90 * 86400000), null, 'loading is not a failed fetch');
});

test('backstop: a loaded heartbeat never triggers it, whatever its contents', () => {
  const later = Date.parse(params.timestamp) + 90 * 86400000;
  assert.notEqual(banner(hb({ lastOkAt: new Date(later - 3600000).toISOString() }), params, later)?.kind, 'unconfirmed');
  assert.notEqual(banner({}, params, later)?.kind, 'unconfirmed', 'even an empty heartbeat object');
  assert.notEqual(banner(hb({ status: 'source_unavailable', failingSince: '2027-01-31T00:00:00Z' }), params, later)?.kind, 'unconfirmed');
});
