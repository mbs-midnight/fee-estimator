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
