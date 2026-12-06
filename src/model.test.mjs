import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  feeDust, priceMultiplier, blocksToMultiply, budget,
  DUST_PER_NIGHT_PER_DAY, DUST_CAP_PER_NIGHT, TIME_TO_CAP_S, SPECKS_PER_DUST,
} from './model.js';

const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const FACTORS = params.scenarios.find((s) => s.current).factors;

test('DUST constants match the ledger', () => {
  assert.equal(DUST_CAP_PER_NIGHT, 5);
  assert.ok(Math.abs(DUST_PER_NIGHT_PER_DAY - 0.7142688) < 1e-6);
  assert.equal(TIME_TO_CAP_S, 604815); // dust.rs div_ceil
});

test('fee model reproduces every preset’s mainnet-charged fee within 2.5%', () => {
  // Each preset is priced at the parameters its source transaction was charged
  // at (its parent block's overall_price and factors), and compared with the fee
  // the chain charged. Presets built off mainnet (source.net !== 'mainnet') carry
  // no charged fee and are checked against Transaction.fees() instead.
  assert.ok(presets.presets.length > 0);
  for (const p of presets.presets) {
    const modeled = feeDust(p.frac, p.source.price, p.source.factors);
    const reference = Number(p.source.feeSpeck ?? p.source.exactFeeSpeck) / SPECKS_PER_DUST;
    assert.ok(reference > 0, `${p.id}: no reference fee`);
    const err = Math.abs(modeled / reference - 1);
    assert.ok(err < 0.025, `${p.id}: modeled ${modeled} vs charged ${reference} (${(err * 100).toFixed(2)}%)`);
  }
});

test('params: ledger-9 floor and min ratio; a clamp scenario for every resource', () => {
  assert.equal(params.minBlockPrice, 10);
  assert.equal(params.costDimensionMinRatio, 0.25);
  assert.deepEqual(params.scenarios.map((s) => s.dominant).sort(), ['block', 'compute', 'read', 'write']);
  assert.equal(params.scenarios.filter((s) => s.current).length, 1);
  assert.equal(params.scenarios[0].dominant, params.regimes.at(-1).dominant);
  for (const sc of params.scenarios.filter((s) => s.settled)) {
    const f = Object.values(sc.factors);
    const max = Math.max(...f);
    assert.ok(Math.abs(f.reduce((a, b) => a + b, 0) / 4 - 1) < 1e-12, `${sc.id}: factors do not average 1`);
    for (const x of f) if (x !== max) assert.ok(Math.abs(x / max - params.costDimensionMinRatio) < 1e-12, `${sc.id}: not at clamp`);
    assert.equal(sc.factors[sc.dominant], max);
  }
  // Mainnet has been block-space-short once: that what-if carries its dates.
  assert.ok(params.scenarios.find((s) => s.dominant === 'block').periods.length >= 1);
});

test('price controller is neutral at 50% and bounded at the clamps', () => {
  assert.equal(priceMultiplier(0.5), 1);
  assert.ok(Math.abs(priceMultiplier(0.99) - 1.045951) < 1e-5);
  assert.ok(Math.abs(priceMultiplier(0.01) - 0.954049) < 1e-5);
  assert.ok(Math.abs(blocksToMultiply(2, 0.75) - 63.4) < 0.5);
});

test('budget: 1,000 light calls a day at the ledger-9 floor', () => {
  const call = presets.presets.find((p) => p.id === 'call_light');
  const b = budget({
    rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS,
    bufferPct: 0, nightUsd: 0.02, peakTxPerHour: 100, peakHours: 1, inflightSeconds: 30,
  });
  // call_light is a mainnet call charged 0.202927 DUST at price 10 (write-dominant clamp).
  assert.ok(Math.abs(b.avgFee - 0.2029) < 0.0005);
  assert.ok(Math.abs(b.dailyBurn - 202.9) < 0.5);
  assert.ok(Math.abs(b.nightEquilibrium - 284.1) < 1);
  assert.equal(b.walletsNeeded, 1);
});

test('concurrency: wallets = ceil(in-flight / UTXOs per wallet)', () => {
  const call = presets.presets.find((p) => p.id === 'call_light');
  const base = { rows: [{ frac: call.frac, txPerDay: 10000 }], price: 10, factors: FACTORS,
    bufferPct: 0, nightUsd: 0.02, peakTxPerHour: 3600, peakHours: 1, inflightSeconds: 30 };
  const one = budget({ ...base, utxosPerWallet: 1 });
  const ten = budget({ ...base, utxosPerWallet: 10 });
  assert.equal(one.concurrent, 30);
  assert.equal(one.walletsNeeded, 30);
  assert.equal(ten.walletsNeeded, 3);
  assert.equal(ten.totalUtxos, 30);
  assert.ok(Math.abs(ten.nightPerUtxo - one.nightPerWallet) < 1e-9);
});

test('UTXO warnings: peak coverage vs one-fee hard limit', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS,
    bufferPct: 25, nightUsd: 0.02, peakTxPerHour: 300, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 };
  // Default page state: each UTXO regenerates less than a fee between turns, but
  // its full reservoir easily covers its share of a 2 h peak. No warning.
  const d = budget(base);
  assert.ok(d.utxoRegenPerTurn < d.avgFee);
  assert.equal(d.utxoPeakAtRisk, false);
  assert.equal(d.utxoTooSmall, false);
  assert.ok(Math.abs(d.utxoPeakSpend - 2 * (300 / d.totalUtxos) * d.avgFee) < 1e-9);

  // A long, heavy peak spread over few UTXOs drains them: at risk, but each
  // reservoir still holds more than one fee.
  const long = budget({ ...base, peakTxPerHour: 3000, peakHours: 48, inflightSeconds: 1, utxosPerWallet: 1 });
  assert.equal(long.utxoPeakAtRisk, true);
  assert.equal(long.utxoTooSmall, false);

  // Hard limit: so many UTXOs that each reservoir is below one fee.
  const tiny = budget({ ...base, rows: [{ frac: call.frac, txPerDay: 1 }], utxosPerWallet: 10000 });
  assert.equal(tiny.utxoTooSmall, true);
});

test('the NIGHT headline does not depend on the NIGHT price; only the dollar figures do', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, bufferPct: 25,
    peakTxPerHour: 300, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 };
  const cheap = budget({ ...base, nightUsd: 0.001 });
  const dear = budget({ ...base, nightUsd: 50 });
  for (const k of ['nightRecommended', 'nightEquilibrium', 'nightForPeak', 'walletsNeeded', 'totalUtxos', 'nightPerUtxo', 'dailyBurn']) {
    assert.equal(cheap[k], dear[k], k);
  }
  assert.ok(Math.abs(dear.usdRecommended / cheap.usdRecommended - 50000) < 1e-6);
});

test('UTXO too small: judged against the largest fee in the mix, not the average', () => {
  const light = presets.presets.find((p) => p.id === 'call_light');
  const heavy = presets.presets.find((p) => p.id === 'call_heavy_state');
  const common = { price: 10, factors: FACTORS, bufferPct: 25, nightUsd: 0.04, peakTxPerHour: 30, peakHours: 1, inflightSeconds: 30 };
  // Size the UTXOs so each holds about 2 DUST when full.
  const sized = (rows) => {
    const probe = budget({ ...common, rows, utxosPerWallet: 1 });
    return budget({ ...common, rows, utxosPerWallet: Math.floor(probe.reservoirDust / 2) });
  };
  const mixed = sized([{ frac: light.frac, txPerDay: 1000 }, { frac: heavy.frac, txPerDay: 10 }]);
  assert.ok(mixed.utxoReservoirDust >= 2 && mixed.utxoReservoirDust < 2.1);
  assert.ok(mixed.avgFee < 1, 'the average fee alone would pass');
  assert.ok(mixed.maxFee > 3, 'heavy-state call costs ~3.5 DUST');
  assert.equal(mixed.utxoTooSmall, true);
  const allLight = sized([{ frac: light.frac, txPerDay: 1000 }]);
  assert.ok(allLight.utxoReservoirDust >= 2);
  assert.equal(allLight.utxoTooSmall, false);
  // A row with no transactions doesn't count.
  const idle = sized([{ frac: light.frac, txPerDay: 1000 }, { frac: heavy.frac, txPerDay: 0 }]);
  assert.equal(idle.maxFee, allLight.maxFee);
  assert.equal(idle.utxoTooSmall, false);
});

test('refill must fit in the gap before the next peak', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, bufferPct: 25, nightUsd: 0.04,
    peakTxPerHour: 3000, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 };
  const once = budget({ ...base, peaksPerDay: 1 });
  assert.ok(once.refillHours > 0 && Number.isFinite(once.refillHours));
  assert.equal(once.peakGapHours, 22);
  assert.equal(once.refillBeforeNextPeak, once.refillHours <= 22);
  const often = budget({ ...base, peaksPerDay: 6 }); // a 2 h peak every 4 h: 2 h to refill
  assert.equal(often.peakGapHours, 2);
  assert.ok(often.refillHours > 2);
  assert.equal(often.refillBeforeNextPeak, false);
  assert.equal(budget({ ...base }).peakGapHours, 22, 'peaks per day defaults to 1');
});

test('zero surplus: refill is never, not indefinitely', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const b = budget({ rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, bufferPct: 0, nightUsd: 0.04,
    peakTxPerHour: 3000, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 });
  assert.ok(Math.abs(b.surplusPerDay) < 1e-9);
  assert.equal(b.noSurplus, true);
  assert.equal(b.refillHours, Infinity);
  assert.equal(b.refillBeforeNextPeak, false);
  const buffered = budget({ rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, bufferPct: 25, nightUsd: 0.04,
    peakTxPerHour: 3000, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 });
  assert.equal(buffered.noSurplus, false);
});
