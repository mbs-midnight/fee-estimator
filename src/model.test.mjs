import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  feeDust, priceMultiplier, blocksToMultiply, budget, checkPeak, PEAK_ERRORS,
  dustRates, SPECKS_PER_DUST,
} from './model.js';

const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const FACTORS = params.scenarios.find((s) => s.current).factors;

test('DUST rates come from params.json (mainnet ledgerParameters), not constants', () => {
  const r = dustRates(params.dust);
  assert.equal(r.timeToCapS, params.dust.timeToCapS, 'matches the ledger-decoded time_to_cap');
  assert.equal(r.capPerNight, params.dust.nightDustRatio / 1e9);
  assert.ok(Math.abs(r.perNightPerDay - params.dust.generationDecayRate * 86400 / 1e9) < 1e-12);
  // and they follow the parameters: double the decay rate, double the generation
  const r2 = dustRates({ ...params.dust, generationDecayRate: params.dust.generationDecayRate * 2 });
  assert.ok(Math.abs(r2.perNightPerDay / r.perNightPerDay - 2) < 1e-12);
  assert.throws(() => dustRates({}), /DUST parameters missing/);
});

test('block time comes from params.json, measured on mainnet', () => {
  assert.ok(params.blockTimeS > 0);
  assert.equal(params.blockTime.blocks, 1000);
  assert.ok(params.blockTime.toHeight - params.blockTime.fromHeight === 1000);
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
    rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust,
    bufferPct: 0, nightUsd: 0.02, peakTxPerHour: 100, peakHours: 1, inflightSeconds: 30,
  });
  // call_light is a mainnet call charged 0.202927 DUST at price 10 (write-dominant clamp).
  assert.ok(Math.abs(b.avgFee - 0.2029) < 0.0005);
  assert.ok(Math.abs(b.dailyBurn - 202.9) < 0.5);
  assert.ok(Math.abs(b.nightEquilibrium - b.dailyBurn / dustRates(params.dust).perNightPerDay) < 1e-9);
  assert.ok(Math.abs(b.nightEquilibrium - 284.1) < 1);
  assert.equal(b.walletsNeeded, 1);
});

test('concurrency: wallets = ceil(in-flight / UTXOs per wallet)', () => {
  const call = presets.presets.find((p) => p.id === 'call_light');
  const base = { rows: [{ frac: call.frac, txPerDay: 10000 }], price: 10, factors: FACTORS, dust: params.dust,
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
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust,
    bufferPct: 25, nightUsd: 0.02, peakTxPerHour: 300, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10 };
  // Default page state: each UTXO regenerates less than a fee between turns, but
  // its full reservoir easily covers its share of a 2 h peak. No warning.
  const d = budget(base);
  assert.ok(d.utxoRegenPerTurn < d.avgFee);
  assert.equal(d.utxoPeakAtRisk, false);
  assert.equal(d.utxoTooSmall, false);
  assert.ok(Math.abs(d.utxoPeakSpend - 2 * (300 / d.totalUtxos) * d.avgFee) < 1e-9);

  // With the headline sized to cover the peak, each UTXO (an equal share of
  // the reservoir and of the peak) lasts the peak too, even for a heavy peak
  // spread over few UTXOs.
  const heavyPeak = budget({ ...base, rows: [{ frac: call.frac, txPerDay: 20000 }], peakTxPerHour: 3000, peakHours: 4, inflightSeconds: 1, utxosPerWallet: 1 });
  assert.equal(heavyPeak.utxoPeakAtRisk, false);
  assert.equal(heavyPeak.utxoTooSmall, false);

  // Hard limit: so many UTXOs that each reservoir is below one fee.
  const tiny = budget({ ...base, rows: [{ frac: call.frac, txPerDay: 1 }], peakTxPerHour: 0.5, utxosPerWallet: 10000 });
  assert.equal(tiny.utxoTooSmall, true);
});

test('the NIGHT headline does not depend on the NIGHT price; only the dollar figures do', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25,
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
  const common = { price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25, nightUsd: 0.04, peakTxPerHour: 30, peakHours: 1, inflightSeconds: 30 };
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

test('peaks are part of the daily total: off-peak burn and refill follow from it', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 0, nightUsd: 0.04,
    peakTxPerHour: 300, peakHours: 2, inflightSeconds: 30, utxosPerWallet: 10, peaksPerDay: 1 };
  const b = budget(base);
  assert.equal(b.peakTxPerDay, 600);
  assert.ok(Math.abs(b.offPeakBurnPerHour - (b.dailyBurn - 300 * b.avgFee * 2) / 22) < 1e-12);
  // One peak a day at the equilibrium: what the peak drains, the off-peak
  // surplus refills exactly by the next peak.
  assert.equal(b.sizedBy, 'daily burn');
  assert.ok(Math.abs(b.refillHours - b.peakGapHours) < 1e-6);
  assert.equal(b.refillBeforeNextPeak, true);
  assert.equal(b.valid, true);
});

test('peaks that add up to more than the daily total: an error, and no sizing', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25, nightUsd: 0.04,
    peakTxPerHour: 300, peakHours: 2, inflightSeconds: 42, utxosPerWallet: 10, peaksPerDay: 1 };
  // 300 x 2 x 1 = 600 <= 1,000: fine. Exactly the daily total is still fine.
  assert.equal(budget(base).valid, true);
  assert.equal(budget({ ...base, peakTxPerHour: 500 }).valid, true, '500 x 2 = 1,000');
  // Each input alone can push it over: rate, length, repeats.
  for (const over of [{ peakTxPerHour: 600 }, { peakHours: 4 }, { peaksPerDay: 2 }]) {
    const b = budget({ ...base, ...over });
    assert.equal(b.valid, false, JSON.stringify(over));
    assert.equal(b.error.message, 'Your peaks add up to more transactions than your daily total.');
    assert.equal(b.nightRecommended, undefined, 'no sizing from inconsistent inputs');
    assert.equal(b.sizedBy, undefined);
    assert.equal(b.peakTxPerDay, 1200);
  }
  assert.equal(checkPeak({ txPerDay: 1000, peakTxPerHour: 1, peakHours: 5, peaksPerDay: 5 }).message, PEAK_ERRORS.peaksExceedDay);
  assert.equal(checkPeak({ txPerDay: 1000, peakTxPerHour: 0, peakHours: 2, peaksPerDay: 1 }), null);
  // No transactions at all and any peak: inconsistent.
  assert.equal(budget({ ...base, rows: [{ frac: call.frac, txPerDay: 0 }] }).valid, false);
});

test('the recommended NIGHT never triggers its own refill or reservoir warnings', () => {
  const light = presets.presets.find((p) => p.id === 'call_light');
  const heavy = presets.presets.find((p) => p.id === 'call_heavy_state');
  let checked = 0;
  for (const daily of [100, 1000, 20000]) for (const peaksPerDay of [1, 2, 4, 6, 8, 12]) for (const peakHours of [0.5, 1, 2, 3])
    for (const share of [0.2, 0.5, 0.9]) for (const bufferPct of [0, 25]) {
      if (peakHours * peaksPerDay >= 24) continue;
      const peakTxPerHour = daily * share / (peakHours * peaksPerDay);
      const b = budget({ rows: [{ frac: light.frac, txPerDay: daily * 0.9 }, { frac: heavy.frac, txPerDay: daily * 0.1 }], price: 10, factors: FACTORS, dust: params.dust,
        bufferPct, nightUsd: 0.04, peakTxPerHour, peakHours, peaksPerDay, inflightSeconds: 30, utxosPerWallet: 10 });
      const tag = JSON.stringify({ daily, peaksPerDay, peakHours, share, bufferPct, sizedBy: b.sizedBy });
      assert.equal(b.refillBeforeNextPeak, true, `refill warning: ${tag}`);
      assert.ok(b.burstHoursCovered >= peakHours * (1 - 1e-9), `reservoir runs out: ${tag}`);
      assert.equal(b.noSurplus, false, tag);
      assert.equal(b.utxoPeakAtRisk, false, tag);
      assert.ok(b.nightRecommended >= b.nightForBurn * (1 - 1e-12));
      checked++;
    }
  assert.ok(checked > 300);
});

test('sizing: with the peak inside the daily total, the equilibrium is always enough', () => {
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const base = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 0, nightUsd: 0.04, inflightSeconds: 30, utxosPerWallet: 10 };
  // 6 peaks of 2 h carrying 90% of the day: the refill constraint equals the equilibrium.
  const six = budget({ ...base, peakTxPerHour: 900 / 12, peakHours: 2, peaksPerDay: 6 });
  assert.ok(Math.abs(six.nightForRefill / six.nightEquilibrium - 1) < 1e-9);
  assert.ok(six.nightForReservoir < six.nightEquilibrium, 'a full reservoir is ~7 days of generation');
  assert.equal(six.sizedBy, 'daily burn');
  assert.ok(Math.abs(six.refillHours - six.peakGapHours) < 1e-6, 'refills exactly in the gap at the equilibrium');
  // Everything in one 1-hour peak: still the equilibrium.
  const one = budget({ ...base, peakTxPerHour: 1000, peakHours: 1, peaksPerDay: 1 });
  assert.equal(one.sizedBy, 'daily burn');
  // The whole day as one constant peak is consistent too.
  const flat = budget({ ...base, peakTxPerHour: 1000 / 24, peakHours: 24, peaksPerDay: 1 });
  assert.equal(flat.valid, true);
  assert.equal(flat.sizedBy, 'daily burn');
});

test('in-flight default comes from the mainnet p90 for contract calls', () => {
  const p = params.inflightProxy;
  assert.ok(p, 'params.json carries inflightProxy');
  assert.ok(p.p90S >= p.medianS && p.medianS > 0);
  assert.ok(p.n >= 50);
  const proxy = JSON.parse(readFileSync(new URL('../data/inflight_proxy.json', import.meta.url)));
  assert.equal(p.p90S, proxy.p90S);
});

// ---- peak day --------------------------------------------------------------------
const PEAK_DAY_EXAMPLE = () => {
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  return {
    rows: [
      { frac: by.call_light.frac, txPerDay: 178 },
      { frac: by.shielded_transfer_2.frac, txPerDay: 271 },
      { frac: by.call_typical.frac, txPerDay: 0.07 },
    ],
    price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25, nightUsd: 0.04,
    peakTxPerHour: 875, peakHours: 4, peaksPerDay: 0.0714, inflightSeconds: 42, utxosPerWallet: 10,
  };
};

// Hour-by-hour reservoir, independent of the model's own segments: one cycle is
// the peak (peakHours at peakTxPerHour), then the rest of that day carrying
// peakDayTx minus the peak (only when peakDayTx is given and peaks are less often
// than daily), then the rest of the cycle carrying what is left of the daily
// total; with no peak day, every non-peak hour at one even rate. Steps of dt hours.
function simulateLowest(input, N, { dt = 0.5, cycles = 3 } = {}) {
  const b = budget(input);
  const { capPerNight, perNightPerDay } = dustRates(input.dust);
  const peaks = input.peaksPerDay, C = peaks > 0 ? 24 / peaks : 24, h = input.peakHours, r = input.peakTxPerHour;
  const cycleTx = b.txPerDay * C / 24, peakTx = r * h;
  const dayRest = Math.min(24, C) - h, withDay = input.peakDayTx != null && C > 24;
  const restRate = withDay ? (input.peakDayTx - peakTx) / dayRest : (cycleTx - peakTx) / (C - h);
  const baseRate = withDay ? (cycleTx - input.peakDayTx) / (C - 24) : restRate;
  const txPerHour = (t) => (t < h ? r : t < Math.min(24, C) ? restRate : baseRate);
  const cap = N * capPerNight, gen = N * perNightPerDay / 24;
  let R = cap, low = cap;
  for (let c = 0; c < cycles; c++) for (let t = 0; t < C - 1e-9; t += dt) {
    R = Math.min(cap, R + (gen - txPerHour(t + dt / 2) * b.avgFee) * dt);
    low = Math.min(low, R);
  }
  return { low, cap };
}

test('peak day: the busy-day example is sized for the whole day, with the buffer on top', () => {
  const ex = PEAK_DAY_EXAMPLE();
  // Without a peak day the 4 h peak alone already needs more than the equilibrium,
  // and the buffer goes on top of that.
  const before = budget(ex);
  assert.equal(before.sizedBy, 'peak size');
  assert.ok(Math.abs(before.nightRecommended - before.nightForReservoir * 1.25) < 1e-9);
  const b = budget({ ...ex, peakDayTx: 5001 });
  assert.equal(b.valid, true);
  assert.equal(b.sizedBy, 'peak day');
  assert.ok(b.nightRecommended >= 393 * 1.25, `recommended ${b.nightRecommended}`);
  assert.ok(Math.abs(b.nightRecommended - b.nightForPeakDay * 1.25) < 1e-9, 'the buffer applies to the binding constraint');
  // The whole-day bound: start full, earn that day's generation.
  const { capPerNight, perNightPerDay } = dustRates(params.dust);
  assert.ok(b.nightForPeakDay >= 5001 * b.avgFee / (capPerNight + perNightPerDay) * (1 - 1e-12));
  // ...and it is exactly enough: the reservoir bottoms out at zero with no buffer.
  const exact = simulateLowest({ ...ex, peakDayTx: 5001 }, b.nightForPeakDay, { dt: 0.25 });
  assert.ok(exact.low >= -1e-9 * exact.cap && exact.low < 0.02 * exact.cap, `lowest ${exact.low} of ${exact.cap}`);
  assert.ok(simulateLowest({ ...ex, peakDayTx: 5001 }, b.nightForPeakDay * 0.98).low < 0, '2% less runs dry');
  // The recommendation itself never runs dry.
  assert.ok(simulateLowest({ ...ex, peakDayTx: 5001 }, b.nightRecommended).low >= 0);
});

test('peak day: left unset it changes nothing; a uniform load is unchanged', () => {
  const ex = PEAK_DAY_EXAMPLE();
  const unset = budget(ex);
  assert.equal(budget({ ...ex, peakDayTx: null }).nightRecommended, unset.nightRecommended);
  assert.equal(budget({ ...ex, peakDayTx: undefined }).nightRecommended, unset.nightRecommended);
  assert.equal(unset.peakDay, 875 * 4, 'the default is peak tx/h x peak hours');
  // Uniform: no peak, or a "peak" at the average rate. Equilibrium x buffer exactly.
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const flat = { rows: [{ frac: call.frac, txPerDay: 2400 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25, nightUsd: 0.04, inflightSeconds: 42, utxosPerWallet: 10 };
  for (const b of [budget({ ...flat, peakTxPerHour: 0, peakHours: 0, peaksPerDay: 0 }), budget({ ...flat, peakTxPerHour: 100, peakHours: 2, peaksPerDay: 1 }),
    budget({ ...flat, peakTxPerHour: 100, peakHours: 2, peaksPerDay: 1, peakDayTx: 2400 })]) {
    assert.equal(b.sizedBy, 'daily burn');
    assert.ok(Math.abs(b.nightRecommended / (b.nightEquilibrium * 1.25) - 1) < 1e-12);
  }
});

test('peak day: validated like the other peak inputs', () => {
  const ex = PEAK_DAY_EXAMPLE();
  const below = budget({ ...ex, peakDayTx: 3499 });
  assert.equal(below.valid, false);
  assert.equal(below.error.message, PEAK_ERRORS.peakDayBelowPeak);
  assert.equal(below.nightRecommended, undefined);
  assert.equal(budget({ ...ex, peakDayTx: 3500 }).valid, true, 'exactly the peak is fine');
  // 449.07 tx/day over a cycle of 24 / 0.0714 h carries about 6,289 tx.
  const cycleTx = 449.07 / 0.0714;
  assert.equal(budget({ ...ex, peakDayTx: Math.floor(cycleTx) }).valid, true);
  const over = budget({ ...ex, peakDayTx: Math.ceil(cycleTx) + 1 });
  assert.equal(over.valid, false);
  assert.equal(over.error.message, PEAK_ERRORS.peakDayExceedsCycle);
  // Daily or more frequent peaks: a peak day can't exceed one day's total.
  const call = presets.presets.find((p) => p.id === 'call_typical');
  const daily = { rows: [{ frac: call.frac, txPerDay: 1000 }], price: 10, factors: FACTORS, dust: params.dust, bufferPct: 25, nightUsd: 0.04,
    peakTxPerHour: 300, peakHours: 2, peaksPerDay: 1, inflightSeconds: 42, utxosPerWallet: 10 };
  assert.equal(budget({ ...daily, peakDayTx: 1000 }).valid, true);
  assert.equal(budget({ ...daily, peakDayTx: 1001 }).error.message, PEAK_ERRORS.peakDayExceedsCycle);
  assert.equal(checkPeak({ txPerDay: 1000, peakTxPerHour: 300, peakHours: 2, peaksPerDay: 1, peakDayTx: 599 }).message, PEAK_ERRORS.peakDayBelowPeak);
});

test('hour-by-hour: the recommended NIGHT never lets the reservoir go negative', () => {
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  let checked = 0, peakDaySized = 0;
  for (const peaksPerDay of [1 / 14, 1 / 7, 0.25, 0.5, 1, 2, 3]) for (const peakHours of [1, 2, 4]) for (const share of [0.1, 0.5, 0.9])
    for (const dayFill of [null, 0, 0.3, 0.7, 1]) for (const bufferPct of [0, 25]) for (const mix of [['call_light', 'shielded_transfer_2'], ['call_typical', 'call_heavy_state']]) {
      const C = 24 / peaksPerDay;
      if (peakHours * peaksPerDay >= 24) continue;
      const txPerDay = 1000, cycleTx = txPerDay * C / 24;
      const peakTxPerHour = Math.min(cycleTx, txPerDay) * share / peakHours; // the peak takes a share of a day's (or cycle's) total
      // dayFill: where the peak day sits between "just the peak" (0) and everything the cycle allows (1).
      const peakTx = peakTxPerHour * peakHours, dayMax = txPerDay * Math.max(1, 1 / peaksPerDay);
      const peakDayTx = dayFill == null ? null : peakTx + (Math.min(dayMax, cycleTx) - peakTx) * dayFill;
      const input = { rows: [{ frac: by[mix[0]].frac, txPerDay: txPerDay * 0.6 }, { frac: by[mix[1]].frac, txPerDay: txPerDay * 0.4 }],
        price: 10, factors: FACTORS, dust: params.dust, bufferPct, nightUsd: 0.04, peakTxPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds: 42, utxosPerWallet: 10 };
      const b = budget(input);
      const tag = JSON.stringify({ peaksPerDay, peakHours, share, dayFill, bufferPct, mix, sizedBy: b.sizedBy });
      assert.equal(b.valid, true, tag);
      const { low, cap } = simulateLowest(input, b.nightRecommended);
      assert.ok(low >= -1e-9 * cap, `reservoir went to ${low} of ${cap}: ${tag}`);
      assert.equal(b.refillBeforeNextPeak, true, `refill warning: ${tag}`);
      assert.equal(b.noSurplus, false, tag);
      if (b.sizedBy === 'peak day') peakDaySized++;
      checked++;
    }
  assert.ok(checked > 1000, `checked ${checked}`);
  assert.ok(peakDaySized > 50, `the sweep reaches the new constraint (${peakDaySized} cases)`);
});
