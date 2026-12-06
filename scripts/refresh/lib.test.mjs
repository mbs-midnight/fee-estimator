import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSamples, nextRegimes, materialChange, gate, churn, sourceEndReminder, THRESHOLDS } from './lib.mjs';
import { clampFactors } from '../../src/model.js';

const W = clampFactors('write', 0.25), B = clampFactors('block', 0.25);
const day = (factorsAt, price = () => 10) => Array.from({ length: 24 }, (_, i) => ({
  height: 1000 + i * 600, time: new Date(Date.UTC(2026, 11, 5, i)).toISOString(), price: price(i), factors: factorsAt(i),
}));
const regimes = [{ dominant: 'write', settled: true, fromHeight: 1, from: '2026-11-22T05:05:48.000Z', toHeight: null, to: null }];

test('summarizeSamples: median price resists a one-block spike; settled vs mixed', () => {
  const s = summarizeSamples(day(() => W, (i) => (i === 5 ? 10.059 : 10)), 0.25);
  assert.equal(s.medianPrice, 10);
  assert.equal(s.maxPrice, 10.059);
  assert.equal(s.dominant, 'write');
  assert.equal(s.settledState, 'settled');
  const wobble = summarizeSamples(day((i) => (i % 2 ? W : { ...W, block: W.block * 1.05 })), 0.25);
  assert.equal(wobble.settledState, 'mixed');
});

test('nextRegimes: a clear majority flip starts a new regime; a mixed day changes nothing', () => {
  const flip = nextRegimes(regimes, summarizeSamples(day((i) => (i < 4 ? W : B)), 0.25));
  assert.equal(flip.changed, true);
  assert.equal(flip.regimes.length, 2);
  assert.equal(flip.regimes[1].dominant, 'block');
  assert.equal(flip.regimes[0].toHeight, flip.regimes[1].fromHeight);
  const split = nextRegimes(regimes, summarizeSamples(day((i) => (i < 10 ? W : B)), 0.25));
  assert.equal(split.changed, false, '14 of 24 is not a clear majority');
  const mixed = nextRegimes(regimes, summarizeSamples(day((i) => (i % 2 ? W : { ...W, block: W.block * 1.05 })), 0.25));
  assert.equal(mixed.changed, false);
  const off = nextRegimes(regimes, summarizeSamples(day(() => ({ read: 0.5, compute: 0.5, block: 0.9, write: 2.1 })), 0.25));
  assert.equal(off.changed, true);
  assert.equal(off.regimes[0].settled, false);
});

test('materialChange: governance edits and > 1% median price moves only', () => {
  const base = { min_block_price: 10, price_adjustment_a_parameter: 100, cost_dimension_min_ratio: 0.25, cost_model_factors: { v: 0.25 },
    block_limits_ps_bytes: { b: 1 }, limits: {}, dust: {}, cardano_to_midnight_bridge_fee_basis_points: 500, c_to_m_bridge_min_amount: 1000,
    cost_model_hash: 'abc', samples: { medianPrice: 10 } };
  assert.deepEqual(materialChange(base, { ...base, samples: { medianPrice: 10.05 } }), []);
  assert.equal(materialChange(base, { ...base, samples: { medianPrice: 10.2 } }).length, 1);
  assert.match(materialChange(base, { ...base, min_block_price: 20 })[0], /min_block_price/);
  assert.match(materialChange(base, { ...base, cost_model_hash: 'def' })[0], /cost_model_hash/);
  assert.match(materialChange(base, { ...base, cardano_to_midnight_bridge_fee_basis_points: 100 })[0], /bridge/);
});

test('gate: today’s scan passes; each threshold fails on its own', () => {
  const ok = { decodeErrors: 0, kept: 12458, fees: { modelVsExactAbsSpeck: { max: 2 }, exactVsCharged: { p99: 0.00016, max: 0.00026 } } };
  assert.deepEqual(gate(ok), { pass: true, failures: [] });
  const bad = (patch) => gate({ ...ok, ...patch });
  assert.equal(bad({ decodeErrors: 1 }).pass, false);
  assert.equal(bad({ kept: 299 }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, modelVsExactAbsSpeck: { max: 11 } } }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, exactVsCharged: { p99: 0.0011, max: 0.002 } } }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, exactVsCharged: { p99: 0.0002, max: 0.006 } } }).pass, false);
  assert.equal(bad({ fees: {} }).pass, false, 'missing numbers fail closed');
  assert.equal(THRESHOLDS.exactVsChargedMax, 0.005);
});

test('churn: under 2% is noise; over 2%, a lost preset or a new one publishes', () => {
  const frac = (w) => ({ read_time: 0.002, compute_time: 0.004, block_usage: 0.007, bytes_written: w, bytes_churned: 0.0003 });
  const old = { presets: [{ id: 'a', frac: frac(0.0068) }, { id: 'b', frac: frac(0.01) }] };
  assert.equal(churn(old, { presets: [{ id: 'a', frac: frac(0.0069) }, { id: 'b', frac: frac(0.01) }] }, 10, W).changed, false);
  assert.equal(churn(old, { presets: [{ id: 'a', frac: frac(0.0080) }, { id: 'b', frac: frac(0.01) }] }, 10, W).changed, true);
  assert.match(churn(old, { presets: [{ id: 'a', frac: frac(0.0068) }] }, 10, W).reasons[0], /no longer found/);
  assert.match(churn(old, { presets: [...old.presets, { id: 'c', frac: frac(0.01) }] }, 10, W).reasons[0], /new preset/);
});

test('sourceEndReminder: only for the ending provider, only from 2027-01-20', () => {
  assert.equal(sourceEndReminder('2027-01-19T12:00:00Z', 'midnight-mainnet.blockfrost.io'), null);
  const r = sourceEndReminder('2027-01-20T05:00:00Z', 'midnight-mainnet.blockfrost.io');
  assert.equal(r.daysLeft, 11);
  assert.equal(sourceEndReminder('2027-01-25T05:00:00Z', 'indexer.example.org'), null);
});
