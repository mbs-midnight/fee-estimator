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
