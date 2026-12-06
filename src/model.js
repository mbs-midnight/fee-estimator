// model.js -- the arithmetic behind the estimator. Pure functions, no React.
//
// Sources (all read from midnightntwrk/midnight-ledger, not from documentation):
// ledger-9 branch, commit b3a2d07 (2026-11-30):
//   fee      base-crypto/src/cost_model.rs:408  FeePrices::overall_cost
//            ledger/src/structure.rs:2290       Transaction::fees = overall_cost(normalize(cost()))
//            ledger/src/structure.rs:2486       application_cost: each segment's writes are netted
//                                               against its own deletions (9.1.0.1) before the
//                                               segments are summed, so the formula below, applied
//                                               to tx.cost(), needs no per-segment term
//   dust     ledger/src/dust.rs:1453            INITIAL_DUST_PARAMETERS, generation math
//   pricing  base-crypto/src/cost_model.rs:354  update_from_fullness; :833 price_adjustment_function
//            ledger/src/semantics.rs:1725       overall_price floored at min_block_price
//
// Live parameter values (price floor, factors, a, cost_dimension_min_ratio) come
// from src/presets.json, decoded from mainnet ledgerParameters.

// ---- protocol constants -------------------------------------------------------
export const SPECKS_PER_DUST = 1e15;
export const STARS_PER_NIGHT = 1e6;
export const NIGHT_DUST_RATIO = 5e9;        // SPECK of capacity per STAR  -> 5 DUST per NIGHT
export const GENERATION_DECAY_RATE = 8267;  // SPECK per STAR per second
export const BLOCK_TIME_S = 6;
export const PRICE_ADJUSTMENT_A = 100;      // default only; pass presets.params.priceAdjustmentA

export const DUST_CAP_PER_NIGHT = NIGHT_DUST_RATIO * STARS_PER_NIGHT / SPECKS_PER_DUST; // 5
export const DUST_PER_NIGHT_PER_DAY = GENERATION_DECAY_RATE * STARS_PER_NIGHT * 86400 / SPECKS_PER_DUST; // 0.7142688
// ledger/src/dust.rs:978 DustParameters::time_to_cap: night_dust_ratio.div_ceil(generation_decay_rate)
export const TIME_TO_CAP_S = Math.ceil(NIGHT_DUST_RATIO / GENERATION_DECAY_RATE); // 604,815 s ~= 7.0 days
export const BLOCKS_PER_DAY = 86400 / BLOCK_TIME_S;

// ---- fee -------------------------------------------------------------------------
// fee_DUST = price * ( max(f_read*r, f_compute*c, f_block*b) + f_write*(w + churn) )
// where r,c,b,w,churn are the transaction's costs as fractions of the block limits.
export function feeDust(frac, price, factors) {
  const util = Math.max(
    factors.read * frac.read_time,
    factors.compute * frac.compute_time,
    factors.block * frac.block_usage,
  );
  const writes = factors.write * (frac.bytes_written + frac.bytes_churned);
  return price * (util + writes);
}

// Which term of the fee formula dominates, for explanation in the UI.
export function feeAnatomy(frac, price, factors) {
  const terms = {
    read_time: factors.read * frac.read_time,
    compute_time: factors.compute * frac.compute_time,
    block_usage: factors.block * frac.block_usage,
  };
  const utilDim = Object.keys(terms).reduce((a, b) => (terms[a] >= terms[b] ? a : b));
  const util = terms[utilDim];
  const write = factors.write * frac.bytes_written;
  const churn = factors.write * frac.bytes_churned;
  const total = util + write + churn;
  return {
    utilDim,
    utilShare: util / total,
    writeShare: write / total,
    churnShare: churn / total,
    utilDust: price * util,
    writeDust: price * write,
    churnDust: price * churn,
    totalDust: price * total,
  };
}

// ---- price dynamics --------------------------------------------------------------
// Per-block multiplier applied to overall_price after a block of fullness u,
// with u clamped to [0.01, 0.99] as in the ledger's interpolation table.
export function priceMultiplier(fullness, a = PRICE_ADJUSTMENT_A) {
  const u = Math.min(Math.max(fullness, 0.01), 0.99);
  return 1 + Math.log(u / (1 - u)) / a;
}
export function blocksToMultiply(factor, fullness, a = PRICE_ADJUSTMENT_A) {
  const m = priceMultiplier(fullness, a);
  if (m === 1 || factor <= 0) return Infinity;
  return Math.log(factor) / Math.log(m);
}

// ---- budget -----------------------------------------------------------------------
// rows: [{ frac, txPerDay }]
export function budget({ rows, price, factors, bufferPct, nightUsd, peakTxPerHour, peakHours, inflightSeconds, utxosPerWallet = 1, peaksPerDay = 1 }) {
  const priced = rows.map((r) => {
    const fee = feeDust(r.frac, price, factors);
    return { ...r, fee, dailyDust: fee * r.txPerDay };
  });
  const txPerDay = priced.reduce((a, r) => a + r.txPerDay, 0);
  const dailyBurn = priced.reduce((a, r) => a + r.dailyDust, 0);
  const avgFee = txPerDay > 0 ? dailyBurn / txPerDay : 0;
  // The most expensive transaction the mix actually sends: a UTXO that can't hold
  // it when full can never pay it, whatever the average.
  const maxFee = priced.filter((r) => r.txPerDay > 0).reduce((m, r) => Math.max(m, r.fee), 0);

  // Infinite runway: generation must match burn. Generation is linear in NIGHT
  // held, at DUST_PER_NIGHT_PER_DAY, as long as the reservoir is below cap.
  const nightEquilibrium = dailyBurn / DUST_PER_NIGHT_PER_DAY;
  const nightRecommended = nightEquilibrium * (1 + bufferPct / 100);
  const reservoirDust = nightRecommended * DUST_CAP_PER_NIGHT;
  const dailyGeneration = nightRecommended * DUST_PER_NIGHT_PER_DAY;

  // Burst: a full reservoir can absorb spending above the generation rate.
  const peakBurnPerHour = peakTxPerHour * avgFee;
  const generationPerHour = dailyGeneration / 24;
  const netDrainPerHour = Math.max(peakBurnPerHour - generationPerHour, 0);
  const burstHoursCovered = netDrainPerHour > 0 ? reservoirDust / netDrainPerHour : Infinity;
  const peakDrain = netDrainPerHour * peakHours;
  const nightForPeak = peakDrain > 0 ? peakDrain / DUST_CAP_PER_NIGHT : 0; // extra NIGHT so the reservoir covers the peak
  // Refill after a peak comes only from the daily surplus. With generation at or
  // below burn there is none: the reservoir never refills (refillHours = Infinity).
  const surplusPerDay = dailyGeneration - dailyBurn;
  const noSurplus = dailyBurn > 0 && surplusPerDay <= 0;
  const refillHours = peakDrain <= 0 ? 0 : noSurplus ? Infinity : peakDrain / surplusPerDay * 24;
  // Peaks repeat: the reservoir must refill in the gap before the next one.
  const peaks = Math.max(peaksPerDay, 0);
  const peakGapHours = peaks > 0 ? 24 / peaks - peakHours : Infinity;
  const refillBeforeNextPeak = peakDrain <= 0 || (Number.isFinite(refillHours) && refillHours <= peakGapHours);

  // Concurrency. The wallet SDK tracks pending DUST per DUST UTXO, not per
  // wallet (dust-wallet CoreWallet.pendingDust; verified on stagenet 2026-09-11:
  // a wallet with 6 DUST coins pre-proved 6 transactions, pending rising by one
  // per build). Each NIGHT UTXO backs exactly one DUST UTXO, so the number of
  // transactions a wallet can have in flight is its NIGHT UTXO count, provided
  // each UTXO's DUST covers a fee. The balancer selects smallest-first and
  // drains tiny coins into whatever it builds, so UTXOs should be equal-sized.
  const peakTxPerSecond = peakTxPerHour / 3600;
  const concurrent = Math.max(1, Math.ceil(peakTxPerSecond * inflightSeconds));
  const utxos = Math.max(1, Math.floor(utxosPerWallet));
  const walletsNeeded = Math.max(1, Math.ceil(concurrent / utxos));
  const totalUtxos = walletsNeeded * utxos;
  const nightPerWallet = nightRecommended / walletsNeeded;
  const nightPerUtxo = nightRecommended / totalUtxos;
  // A UTXO can pay a fee only from its own DUST: its reservoir must hold at
  // least one fee, and it must regenerate a fee's worth between its turns.
  const utxoReservoirDust = nightPerUtxo * DUST_CAP_PER_NIGHT;
  const utxoTurnSeconds = peakTxPerSecond > 0 ? totalUtxos / peakTxPerSecond : Infinity;
  const utxoRegenPerTurn = nightPerUtxo * DUST_PER_NIGHT_PER_DAY / 86400 * utxoTurnSeconds;
  // Hard limit: a UTXO whose full reservoir is below the largest fee in the mix
  // can never pay that transaction.
  const utxoTooSmall = utxoReservoirDust < maxFee;
  // Peak risk: over the peak, each UTXO pays its share of the peak's fees
  // (peak_hours x its turns per hour x avg fee) from its reservoir plus what it
  // regenerates during the peak. It runs dry only if that is not enough.
  const utxoTurnsPerHour = totalUtxos > 0 ? peakTxPerHour / totalUtxos : 0;
  const utxoPeakSpend = peakHours * utxoTurnsPerHour * avgFee;
  const utxoPeakRegen = nightPerUtxo * DUST_PER_NIGHT_PER_DAY / 24 * peakHours;
  const utxoPeakAvailable = utxoReservoirDust + utxoPeakRegen;
  const utxoPeakAtRisk = utxoPeakSpend > utxoPeakAvailable;

  return {
    priced, txPerDay, dailyBurn, avgFee, maxFee,
    nightEquilibrium, nightRecommended, reservoirDust, dailyGeneration,
    surplusPerDay, noSurplus, peakGapHours, refillBeforeNextPeak,
    runwayDaysNoGeneration: dailyBurn > 0 ? reservoirDust / dailyBurn : Infinity,
    peakBurnPerHour, generationPerHour, netDrainPerHour, burstHoursCovered, nightForPeak, refillHours,
    concurrent, utxos, walletsNeeded, totalUtxos, nightPerWallet, nightPerUtxo,
    utxoReservoirDust, utxoTurnSeconds, utxoRegenPerTurn, utxoTooSmall,
    utxoTurnsPerHour, utxoPeakSpend, utxoPeakRegen, utxoPeakAvailable, utxoPeakAtRisk,
    usdRecommended: nightRecommended * nightUsd,
    usdForPeak: nightForPeak * nightUsd,
  };
}

// ---- fee regimes ------------------------------------------------------------------
// base-crypto/src/cost_model.rs:384-400 (update_from_fullness): every factor is
// raised to at least min_ratio x the largest, then all four are rescaled to
// average 1. At that clamp the dominant factor is 4/(1 + 3*min_ratio) and the
// others min_ratio times that (16/7 and 4/7 at min_ratio 0.25). More load on the
// dominant dimension cannot push it higher; only overall_price moves.
export const FACTOR_DIMS = ['read', 'compute', 'block', 'write'];

export function clampFactors(dominant, minRatio) {
  const top = 4 / (1 + 3 * minRatio);
  return Object.fromEntries(FACTOR_DIMS.map((d) => [d, d === dominant ? top : top * minRatio]));
}

// Which dimension dominates a factor set, and whether it sits at the clamp
// (every other factor within `tol` of min_ratio x the dominant one).
export function classifyFactors(factors, minRatio, tol = 0.01) {
  const dominant = FACTOR_DIMS.reduce((a, b) => (factors[a] >= factors[b] ? a : b));
  const top = factors[dominant];
  const settled = FACTOR_DIMS.filter((d) => d !== dominant)
    .every((d) => Math.abs(factors[d] / (top * minRatio) - 1) <= tol);
  return { dominant, settled };
}
