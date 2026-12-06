import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { switchHistory, fullBlockPhrase } from './copy.js';

const R = (dominant, from, settled = true) => ({ dominant, settled, from });

test('switchHistory: today’s mainnet history', () => {
  const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
  assert.equal(switchHistory(params.regimes), 'Mainnet has switched once already: block space was the bottleneck from 8 to 22 Nov, then state writes.');
});

test('switchHistory: unsettled periods are skipped; no switch, no sentence', () => {
  assert.equal(switchHistory([R('write', '2026-11-06T20:51:24Z', false), R('write', '2026-11-22T05:05:48Z')]), '');
  assert.equal(switchHistory([]), '');
});

test('switchHistory: later switches show up, keeping the 2 most recent', () => {
  const h = [R('write', '2026-11-06T00:00:00Z', false), R('block', '2026-11-08T11:11:00Z'), R('write', '2026-11-22T05:05:48Z'),
    R('compute', '2027-01-03T00:00:00Z'), R('write', '2027-02-10T00:00:00Z')];
  assert.equal(switchHistory(h), 'Mainnet has switched 3 times already: state writes were the bottleneck from 22 Nov to 3 Jan, compute from 3 Jan to 10 Feb, then state writes.');
  assert.equal(switchHistory(h.slice(0, 4)), 'Mainnet has switched twice already: block space was the bottleneck from 8 to 22 Nov, state writes from 22 Nov to 3 Jan, then compute.');
});

test('fullBlockPhrase: writes keep "a full block of"; the others say what fills', () => {
  assert.equal(fullBlockPhrase('write'), 'a full block of state writes costs');
  assert.equal(fullBlockPhrase('block'), 'filling a whole block’s space costs');
  assert.equal(fullBlockPhrase('read'), 'filling a whole block’s reads costs');
  assert.equal(fullBlockPhrase('compute'), 'filling a whole block’s compute costs');
});

import { mainnetToday } from './copy.js';
import { feeDust, clampFactors } from './model.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const call = presets.presets.find((p) => p.id === 'call_typical');
const today = (o = {}) => mainnetToday({ params, presets, feeDust, clampFactors, ...o });

test('mainnetToday: every number comes from params.json and presets.json when there is no heartbeat', () => {
  const t = today({ heartbeat: null });
  assert.equal(t.source, 'build');
  assert.equal(t.floor, params.minBlockPrice);
  assert.equal(t.ratio, 1 / params.costDimensionMinRatio);
  assert.equal(t.dominant, params.scenarios.find((s) => s.current).dominant);
  assert.equal(t.typicalCallDust, feeDust(call.frac, params.overallPrice, params.scenarios.find((s) => s.current).factors));
  // Change the inputs and the outputs follow: nothing is typed in.
  const p2 = { ...params, minBlockPrice: 20, overallPrice: 20, costDimensionMinRatio: 0.2 };
  const t2 = mainnetToday({ params: p2, presets, feeDust, clampFactors, heartbeat: null });
  assert.equal(t2.floor, 20);
  assert.equal(t2.ratio, 5);
  assert.ok(Math.abs(t2.typicalCallDust / t.typicalCallDust - 2) < 1e-12);
});

test('mainnetToday: a healthy heartbeat overrides price and resource; an unhealthy one does not', () => {
  const hb = { status: 'ok', live: { medianPrice: 12.5, dominant: 'block', settledState: 'settled' } };
  const t = today({ heartbeat: hb });
  assert.equal(t.source, 'heartbeat');
  assert.equal(t.price, 12.5);
  assert.equal(t.aboveFloor, true);
  assert.equal(t.dominant, 'block');
  assert.equal(t.typicalCallDust, feeDust(call.frac, 12.5, clampFactors('block', params.costDimensionMinRatio)));
  assert.equal(today({ heartbeat: { ...hb, status: 'source_unavailable' } }).source, 'build');
  assert.equal(today({ heartbeat: undefined }).source, 'build');
});
