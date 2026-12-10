import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSamples, nextRegimes, materialChange, gate, familyGate, updatePresets, sourceEndReminder, swingIssue, THRESHOLDS } from './lib.mjs';
import { clampFactors } from '../../src/model.js';
import { familyKey } from '../lib/txshape.mjs';
import { readFileSync } from 'node:fs';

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
  const ok = { decodeErrors: 0, kept: 12458, keptExcludingDustOnly: 3041, fees: { modelVsExactAbsSpeck: { max: 2 }, exactVsCharged: { p99: 0.00016, max: 0.00026 } } };
  assert.deepEqual(gate(ok), { pass: true, failures: [] });
  const bad = (patch) => gate({ ...ok, ...patch });
  assert.equal(bad({ decodeErrors: 1 }).pass, false);
  assert.equal(bad({ keptExcludingDustOnly: 299 }).pass, false, 'DUST-only traffic does not count toward the minimum');
  assert.equal(bad({ kept: 50000, keptExcludingDustOnly: 120 }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, modelVsExactAbsSpeck: { max: 11 } } }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, exactVsCharged: { p99: 0.0011, max: 0.002 } } }).pass, false);
  assert.equal(bad({ fees: { ...ok.fees, exactVsCharged: { p99: 0.0002, max: 0.006 } } }).pass, false);
  assert.equal(bad({ fees: {} }).pass, false, 'missing numbers fail closed');
  assert.equal(THRESHOLDS.exactVsChargedMax, 0.005);
});

const lim = { read_time: 2e12, compute_time: 2e12, block_usage: 1e6, bytes_written: 50000, bytes_churned: 5e7 };
const row = (fam, written, fee, extra = {}) => ({
  familyKey: fam, family: 'f', height: 100, time: 't', hash: `h${written}-${fee}`, bytes: 7000, kind: 'ContractCall', class: 'call', result: 'SUCCESS',
  fee: String(fee), exactFee: String(fee), modelFee: String(fee), price: 10, factors: W,
  abs: { read_time: 4e9, compute_time: 8e9, block_usage: 7000, bytes_written: written, bytes_churned: 15000 }, ...extra,
});
const frac = (w) => ({ read_time: 0.002, compute_time: 0.004, block_usage: 0.007, bytes_written: w / 50000, bytes_churned: 0.0003 });
const committed = () => ({ blockLimits: lim, presets: [
  { id: 'big', what: 'a call writing ~300 B of state, e.g. updating a few ledger fields', familyKey: 'call:A/x', familyLabel: 'x', frac: frac(340), source: { height: 1, time: '2026-12-01T00:00:00Z' }, status: { state: 'measured' } },
  { id: 'rare', familyKey: 'deploy', familyLabel: 'deploy', frac: frac(23000), source: { height: 2, time: '2026-12-02T00:00:00Z' }, status: { state: 'measured' }, refresh: { minCount: 50, rare: false } },
  { id: 'c2c', familyKey: 'call:B/y+C/z', familyLabel: 'y + z', frac: frac(10), source: { height: 3, time: '2026-12-03T00:00:00Z' }, status: { state: 'measured' }, refresh: { minCount: 5, rare: true } },
] });
const opts = { price: 10, factors: W, now: '2026-12-08T05:17:00Z', window: [1000, 6999] };

test('updatePresets: a big family within 2% is kept; past 2% it updates from its own median', () => {
  const same = Array.from({ length: 60 }, (_, i) => row('call:A/x', 340 + (i % 3), 2e14 + i));
  const r1 = updatePresets(committed(), same, {}, opts);
  assert.equal(r1.perPreset.find((p) => p.id === 'big').action, 'kept (within 2%)');
  const heavier = Array.from({ length: 60 }, (_, i) => row('call:A/x', 500, 3e14 + i));
  const r2 = updatePresets(committed(), heavier, {}, opts);
  const big = r2.presets.presets.find((p) => p.id === 'big');
  assert.equal(r2.perPreset.find((p) => p.id === 'big').action, 'updated');
  assert.equal(big.source.familySize, 60);
  assert.equal(big.frac.bytes_written, 500 / 50000);
  assert.equal(big.status.state, 'measured');
  assert.equal(big.what, 'a call writing ~500 B of state, e.g. updating a few ledger fields', 'its line takes the new bytes written');
  assert.equal(r1.presets.presets.find((p) => p.id === 'big').what, committed().presets[0].what, 'kept: line unchanged');
});

test('updatePresets: under 50 carries forward with the original source; 3 empty runs alert, never swap', () => {
  const few = [row('deploy', 23000, 1e16)];
  const r1 = updatePresets(committed(), few, {}, opts);
  const rare = r1.presets.presets.find((p) => p.id === 'rare');
  assert.equal(rare.status.state, 'carried');
  assert.equal(rare.source.height, 2, 'original source kept');
  assert.deepEqual(rare.frac, committed().presets[1].frac, 'values unchanged');
  assert.equal(r1.state.presets.rare.missingRuns, 0, 'present but few is not missing');
  let state = {};
  let r;
  for (let k = 0; k < 3; k++) { r = updatePresets(committed(), [], state, opts); state = r.state; }
  assert.equal(r.state.presets.rare.missingRuns, 3);
  assert.deepEqual(r.alerts.map((a) => a.id).sort(), ['big', 'c2c', 'rare']);
  assert.equal(r.presets.presets.find((p) => p.id === 'rare').source.height, 2);
});

test('updatePresets: a rare-by-nature family refreshes from 5; below 5 it carries; missing means zero', () => {
  const four = Array.from({ length: 4 }, (_, i) => row('call:B/y+C/z', 900, 9e14 + i));
  const r4 = updatePresets(committed(), four, {}, opts);
  const e4 = r4.perPreset.find((p) => p.id === 'c2c');
  assert.equal(e4.action, 'carried forward');
  assert.equal(e4.min, 5);
  assert.equal(r4.state.presets.c2c.missingRuns, 0, 'four members is below threshold, not missing');
  const five = Array.from({ length: 5 }, (_, i) => row('call:B/y+C/z', 21, 9e14 + i)); // about +10%: under the thin-family limit
  const r5 = updatePresets(committed(), five, {}, opts);
  const p5 = r5.presets.presets.find((p) => p.id === 'c2c');
  assert.equal(r5.perPreset.find((p) => p.id === 'c2c').action, 'updated');
  assert.equal(p5.source.hash, five[2].hash, 'median of the five');
  // a common family with 5 members still carries
  assert.equal(updatePresets(committed(), Array.from({ length: 5 }, (_, i) => row('call:A/x', 900, 9e14 + i)), {}, opts)
    .perPreset.find((p) => p.id === 'big').action, 'carried forward');
});

test('updatePresets: a carried preset whose family returns goes back to measured', () => {
  const c = committed(); c.presets[0].status = { state: 'carried', carriedSince: '2026-12-01T00:00:00Z' };
  const r = updatePresets(c, Array.from({ length: 55 }, (_, i) => row('call:A/x', 340, 2e14 + i)), {}, opts);
  assert.equal(r.presets.presets[0].status.state, 'measured');
  assert.equal(r.changed, true);
});

test('familyGate: an updating family needs 50 members that all match', () => {
  const good = Array.from({ length: 50 }, (_, i) => row('call:A/x', 340, 2e14 + i));
  assert.equal(familyGate(good).pass, true);
  assert.equal(familyGate(good.slice(0, 49)).pass, false);
  const drift = good.map((r, i) => (i === 0 ? { ...r, fee: String(Math.round(2e14 * 0.99)) } : r));
  assert.equal(familyGate(drift).pass, false, 'one tx 1% off charged fails the max');
});

test('sourceEndReminder: only for the ending provider, only from 2027-01-20', () => {
  assert.equal(sourceEndReminder('2027-01-19T12:00:00Z', 'midnight-mainnet.blockfrost.io'), null);
  const r = sourceEndReminder('2027-01-20T05:00:00Z', 'midnight-mainnet.blockfrost.io');
  assert.equal(r.daysLeft, 11);
  assert.equal(sourceEndReminder('2027-01-25T05:00:00Z', 'indexer.example.org'), null);
});

test('familyKey: calls split by segment; multi-call is fallible if any call is', () => {
  const A = [{ __typename: 'ContractCall', address: 'aa', entryPoint: 'mintShadow' }];
  const g = familyKey({ calls: [{ entry: 'mintShadow', g: {}, f: null }] }, A);
  const f = familyKey({ calls: [{ entry: 'mintShadow', g: null, f: {} }] }, A);
  assert.equal(g.key, 'call:aa/mintShadow:guaranteed');
  assert.equal(f.key, 'call:aa/mintShadow:fallible');
  assert.notEqual(g.key, f.key);
  const two = [{ __typename: 'ContractCall', address: 'aa', entryPoint: 'x' }, { __typename: 'ContractCall', address: 'bb', entryPoint: 'y' }];
  assert.equal(familyKey({ calls: [{ entry: 'x', g: {} }, { entry: 'y', g: {}, f: {} }] }, two).key, 'call:aa/x+bb/y:fallible');
  assert.equal(familyKey({ calls: [], unshieldedInputs: 1, unshieldedOutputs: 2, fallibleUnshieldedOffers: 0 }, []).key, 'transfer:1in-2out:guaranteed');
});

test('updatePresets: fallible rows of the same entry point never update a guaranteed preset', () => {
  const c = committed();
  c.presets[0].familyKey = 'call:A/x:guaranteed';
  const fallible = Array.from({ length: 60 }, (_, i) => row('call:A/x:fallible', 200, 1e14 + i));
  const r = updatePresets(c, fallible, {}, opts);
  const e = r.perPreset.find((p) => p.id === 'big');
  assert.equal(e.count, 0);
  assert.equal(e.action, 'carried forward');
  assert.deepEqual(r.presets.presets[0].frac, c.presets[0].frac);
});

test('presets.json: every call preset is pinned with a segment, and carries its refresh threshold', () => {
  const P = JSON.parse(readFileSync(new URL('../../src/presets.json', import.meta.url), 'utf8'));
  for (const p of P.presets) {
    if (p.familyKey.startsWith('call:')) assert.match(p.familyKey, /:(guaranteed|fallible)$/, p.id);
    if (p.refresh?.fixed) continue; // fixed references (deploy sizes) are never refreshed
    assert.ok([5, 50].includes(p.refresh?.minCount), `${p.id}: refresh.minCount`);
    assert.equal(p.refresh.rare, p.refresh.rarity.medianPer6000Blocks < THRESHOLDS.rareBelowPer6000, p.id);
  }
  const heavy = P.presets.find((p) => p.id === 'call_heavy_state');
  assert.match(heavy.familyKey, /\/mintShadow:guaranteed$/);
  assert.equal(heavy.source.bytesWritten, 7431, 'the guaranteed-segment calibration source');
});

test('thin family: under 20 members, a move over 25% is held with an issue; at 20, or within 25%, it publishes', () => {
  assert.equal(THRESHOLDS.thinFamily, 20);
  assert.equal(THRESHOLDS.thinFamilySwing, 0.25);
  const c2c = (r) => r.presets.presets.find((p) => p.id === 'c2c');
  const act = (r, id = 'c2c') => r.perPreset.find((p) => p.id === id).action;
  // 5 members, fee about x3: held, values unchanged, nothing to commit, one swing with every sample.
  const five = Array.from({ length: 5 }, (_, i) => row('call:B/y+C/z', 900, 9e14 + i));
  const held = updatePresets(committed(), five, {}, opts);
  assert.equal(act(held), 'held: large swing on a thin family');
  assert.deepEqual(c2c(held).frac, committed().presets[2].frac);
  assert.deepEqual(c2c(held).status, { state: 'measured' });
  assert.ok(!held.reasons.some((r) => r.startsWith('c2c')), 'nothing published for it');
  assert.equal(held.swings.length, 1);
  const s = held.swings[0];
  assert.equal(s.id, 'c2c'); assert.equal(s.count, 5); assert.ok(s.delta > 0.25);
  assert.equal(s.samples.length, 5);
  assert.equal(s.candidate, five[2].hash);
  // Falls as well as rises; 19 members still held.
  const c = committed(); c.presets[2].frac = frac(900);
  const down = updatePresets(c, Array.from({ length: 19 }, (_, i) => row('call:B/y+C/z', 10, 9e13 + i)), {}, opts);
  assert.equal(act(down), 'held: large swing on a thin family');
  assert.ok(down.swings[0].delta < -0.25);
  // 20 members: publishes.
  const twenty = updatePresets(c, Array.from({ length: 20 }, (_, i) => row('call:B/y+C/z', 10, 9e13 + i)), {}, opts);
  assert.equal(act(twenty), 'updated');
  // Within 25% on a thin family: publishes (covered above with +10%); the 2% rule still applies.
  const small = updatePresets(committed(), Array.from({ length: 5 }, (_, i) => row('call:B/y+C/z', 21, 9e14 + i)), {}, opts);
  assert.equal(act(small), 'updated');
  assert.ok(small.perPreset.find((p) => p.id === 'c2c').delta < 0.25);
  // The issue lists every sample and says nothing was published.
  const issue = swingIssue(s, 'run-url');
  assert.equal(issue.title, 'Large swing on a thin family: c2c');
  assert.match(issue.body, /Not published/);
  assert.equal(issue.body.split('\n').filter((l) => /^\| 100 \|/.test(l)).length, 5);
  assert.match(issue.body, /\(median\)/);
});

test("thin family: this week's deploy case (5 deploys, 10.69 -> 2.03 DUST) would be held", () => {
  const presets = JSON.parse(readFileSync(new URL('../../src/presets.json', import.meta.url), 'utf8'));
  const params = JSON.parse(readFileSync(new URL('../../src/params.json', import.meta.url), 'utf8'));
  const deploy = (written, i) => ({ ...row('deploy', written, 2e15 + i), kind: 'ContractDeploy', class: 'deploy',
    abs: { read_time: 3655000000, compute_time: 5445054576, block_usage: written + 600, bytes_written: written, bytes_churned: 15432 } });
  const c = { blockLimits: presets.blockLimits, presets: [{ id: 'deploy', familyKey: 'deploy', familyLabel: 'contract deployment', refresh: { minCount: 5, rare: true }, status: { state: 'measured' },
    frac: { read_time: 0.0018275, compute_time: 0.002722527288, block_usage: 0.023593, bytes_written: 0.46154, bytes_churned: 0.00030864 }, source: { height: 3744410 } }] };
  const week = [4252, 4268, 4363, 4674, 4799].map(deploy);
  const r = updatePresets(c, week, {}, { price: params.minBlockPrice, factors: params.scenarios.find((x) => x.current).factors, now: 'now', window: [3777069, 3783068] });
  assert.equal(r.perPreset[0].action, 'held: large swing on a thin family');
  assert.ok(Math.abs(r.swings[0].fromDust - 10.6914) < 0.001 && r.swings[0].delta < -0.75, `${r.swings[0].fromDust} -> ${r.swings[0].toDust}`);
});

test('a fixed-reference preset is never refreshed from the window', () => {
  const c = committed(); c.presets[1].refresh = { fixed: true, minCount: 5 };
  const r = updatePresets(c, Array.from({ length: 80 }, (_, i) => row('deploy', 4000, 2e15 + i)), {}, opts);
  assert.equal(r.perPreset.find((p) => p.id === 'rare').action, 'fixed reference (not refreshed)');
  assert.deepEqual(r.presets.presets[1].frac, c.presets[1].frac);
  assert.equal(r.swings.length, 0);
  assert.equal(r.alerts.length, 0);
});
