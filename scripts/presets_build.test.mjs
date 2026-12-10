// Every script that builds or rewrites src/presets.json leaves the fixed
// presets (the three deploy sizes) exactly as committed, and leaves every
// preset with its "what this type is" line matching PRESET_WHAT for its source's
// bytes written: derive_presets.mjs (bootstrap), the weekly refresh
// (updatePresets), pin_families.mjs (pinPresets) and family_rarity.mjs
// (assignRarity). Run on the committed presets.json with synthetic rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { derivePresets } from './derive_presets.mjs';
import { updatePresets, pinPresets, assignRarity } from './refresh/lib.mjs';
import { presetWhat } from '../src/copy.js';

const committed = () => JSON.parse(readFileSync(new URL('../src/presets.json', import.meta.url), 'utf8'));
const fixedOf = (P) => P.presets.filter((p) => p.refresh?.fixed);
const W = { read: 0.5714285714285714, compute: 0.5714285714285714, block: 0.5714285714285714, write: 2.2857142857142856 };

function assertIntact(P, label) {
  const before = fixedOf(committed());
  assert.deepEqual(before.map((p) => p.id), ['deploy_small', 'deploy_medium', 'deploy_large']);
  assert.deepEqual(fixedOf(P), before, `${label}: fixed presets unchanged`);
  for (const p of P.presets) assert.equal(p.what, presetWhat(p.id, p.source.bytesWritten), `${label}: ${p.id}'s line`);
}

// A scan's worth of rows for derive_presets.mjs: every class it picks from.
let n = 0;
const scanRow = (cls, family, written, fee, extra = {}) => ({
  height: 3_800_000 + n, time: 't', hash: `s${n++}`, kind: cls === 'shielded' || cls.startsWith('transfer') ? 'transfer' : 'ContractCall', class: cls, family,
  bytes: 7000, result: 'SUCCESS', fee: String(fee), exactFee: String(fee), modelFee: String(fee), price: 10, factors: W,
  abs: { read_time: 4e9, compute_time: 9e9, block_usage: 7000, bytes_written: written, bytes_churned: 16000 }, ...extra,
});
const scan = () => [
  ...Array.from({ length: 60 }, (_, i) => scanRow('call', 'cheap', 350, 2e14 + i)),
  ...Array.from({ length: 80 }, (_, i) => scanRow('call', 'busy', 420, 2.6e14 + i)),
  ...Array.from({ length: 55 }, (_, i) => scanRow('call', 'mint', 7600, 3.5e15 + i)),
  ...Array.from({ length: 7 }, (_, i) => scanRow('call+c2c+event', 'a+b', 0, 8e14 + i)),
  ...Array.from({ length: 9 }, (_, i) => scanRow('call+event', 'respond', 360, 2.1e14 + i)),
  ...Array.from({ length: 15 }, (_, i) => scanRow('shielded', undefined, 1100, 6.7e14 + i)),
  ...Array.from({ length: 11 }, (_, i) => scanRow('transfer_guaranteed', undefined, 510, 2.6e14 + i, { unshieldedInputs: 1, unshieldedOutputs: 2 })),
  ...Array.from({ length: 4 }, (_, i) => scanRow('deploy', undefined, 5000 + i * 9000, 3e15 + i)),
  scanRow('call', 'cheap', 350, 1e20, { result: 'FAILURE' }),
];
const params = { block_limits_ps_bytes: committed().blockLimits, decoder: 'test' };

test('derive_presets.mjs: fixed presets carried unchanged, every line from PRESET_WHAT, refreshRule kept', () => {
  const rows = scan(), failed = rows.find((r) => r.result === 'FAILURE');
  const { out, cited } = derivePresets({ rows, params, committed: committed(), now: '2026-12-10T00:00:00Z' });
  assertIntact(out, 'derive');
  assert.deepEqual(out.presets.map((p) => p.id), [
    'transfer_guaranteed', 'call_light', 'call_typical', 'call_mainnet', 'call_heavy_state', 'call_c2c', 'call_event', 'shielded_transfer_2',
    'deploy_small', 'deploy_medium', 'deploy_large',
  ]);
  assert.ok(!out.presets.some((p) => p.id === 'deploy'), 'no single deploy preset');
  assert.equal(out.presets.find((p) => p.id === 'call_heavy_state').what, 'a call writing ~7.6 KB of state, e.g. an NFT mint with metadata');
  assert.equal(out.refreshRule, committed().refreshRule);
  assert.ok(!out.presets.some((p) => p.source.hash === failed.hash) && !cited.includes(failed), 'failed transactions excluded');
  assert.ok(cited.length >= 8);
});

test('derive_presets.mjs: a derived preset on the same source keeps its pin; a new source keeps only its threshold', () => {
  const rows = scan(), c = committed();
  const light = c.presets.find((p) => p.id === 'call_light');
  const { out: first } = derivePresets({ rows, params, committed: c });
  light.source.hash = first.presets.find((p) => p.id === 'call_light').source.hash; // same transaction as before
  const { out } = derivePresets({ rows, params, committed: c });
  const kept = out.presets.find((p) => p.id === 'call_light'), moved = out.presets.find((p) => p.id === 'call_typical');
  assert.equal(kept.familyKey, light.familyKey);
  assert.deepEqual(kept.status, light.status);
  assert.equal(moved.familyKey, undefined, 'a new source needs pin_families.mjs');
  assert.deepEqual(moved.refresh, c.presets.find((p) => p.id === 'call_typical').refresh);
});

test('the weekly refresh (updatePresets): fixed presets unchanged, re-pinned lines follow their new bytes', () => {
  const c = committed();
  const fam = (id) => c.presets.find((p) => p.id === id).familyKey;
  const row = (familyKey, written, fee, i) => ({ ...scanRow('call', 'x', written, fee + i), familyKey });
  const rows = [
    ...Array.from({ length: 60 }, (_, i) => row(fam('call_light'), 900, 3e14, i)), // past 2%: re-pinned
    ...Array.from({ length: 60 }, (_, i) => row(fam('call_typical'), 410, Number(c.presets.find((p) => p.id === 'call_typical').source.feeSpeck), i)),
    ...Array.from({ length: 6 }, (_, i) => ({ ...scanRow('deploy', undefined, 40000, 2e16 + i), familyKey: 'deploy' })),
  ];
  const r = updatePresets(c, rows, {}, { price: 10, factors: W, now: '2026-12-10T00:00:00Z', window: [3_800_000, 3_805_999] });
  assertIntact(r.presets, 'refresh');
  const light = r.presets.presets.find((p) => p.id === 'call_light');
  assert.equal(r.perPreset.find((p) => p.id === 'call_light').action, 'updated');
  assert.equal(light.what, 'a call writing ~900 B of state, e.g. bumping a counter or setting a flag');
  for (const id of ['deploy_small', 'deploy_medium', 'deploy_large']) assert.equal(r.perPreset.find((p) => p.id === id).action, 'fixed reference (not refreshed)');
});

test('pin_families.mjs (pinPresets) and family_rarity.mjs (assignRarity) leave the fixed presets alone', () => {
  const P = committed();
  const seen = [];
  pinPresets(P, (p) => { seen.push(p.id); return { key: `k:${p.id}`, label: p.id, time: '2026-12-10T00:00:00.000Z' }; });
  assert.ok(!seen.some((id) => id.startsWith('deploy_')), 'no lookup for fixed presets');
  assert.equal(P.presets.find((p) => p.id === 'call_light').familyKey, 'k:call_light');
  assertIntact(P, 'pin');
  const rows = assignRarity(P, [{ name: 'w1' }, { name: 'w2' }, { name: 'w3' }], (p) => (p.id === 'call_light' ? 1200 : 10));
  assert.ok(!rows.some((r) => r.id.startsWith('deploy_')));
  assert.equal(P.presets.find((p) => p.id === 'call_light').refresh.rare, false);
  assert.equal(P.presets.find((p) => p.id === 'call_event').refresh.minCount, 5);
  assertIntact(P, 'rarity');
});

test('the committed presets.json: every line is PRESET_WHAT\'s for its source', () => assertIntact(committed(), 'presets.json'));
