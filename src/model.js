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
export const PRICE_ADJUSTMENT_A = 100;      // default only; pass presets.params.priceAdjustmentA

// ---- DUST generation, from mainnet's DUST parameters ----------------------------
// `dust` is params.json's dust block (decoded from mainnet ledgerParameters by the
// daily refresh; governance can change it): nightDustRatio (SPECK of capacity per
// STAR) and generationDecayRate (SPECK per STAR per second). Block time likewise
// comes from params.json (measured over the last 1,000 mainnet blocks).
export function dustRates(dust) {
  if (!dust?.nightDustRatio || !dust?.generationDecayRate) throw new Error('dustRates: DUST parameters missing (params.json dust)');
  return {
    capPerNight: dust.nightDustRatio * STARS_PER_NIGHT / SPECKS_PER_DUST,                    // 5 DUST at today's parameters
    perNightPerDay: dust.generationDecayRate * STARS_PER_NIGHT * 86400 / SPECKS_PER_DUST,    // 0.7142688
    // ledger/src/dust.rs:978 DustParameters::time_to_cap: night_dust_ratio.div_ceil(generation_decay_rate)
    timeToCapS: Math.ceil(dust.nightDustRatio / dust.generationDecayRate),                   // 604,815 s ~= 7.0 days
  };
}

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
// Peak inputs describe how the daily total bunches up, so they can't add up to
// more than it. Returns null when consistent, else { code, message }.
export const PEAK_ERRORS = {
  peaksExceedDaily: 'Your peaks add up to more transactions than your daily total.',
  peaksExceedDay: 'Your peaks last more than 24 hours a day.',
  peakDayBelowPeak: 'Your peak day has fewer transactions than its peak hours.',
  peakDayExceedsCycle: 'Your peak day has more transactions than your daily total allows between peaks.',
};
// peakDayTx: transactions on the day that contains a peak, peak hours included.
// Optional; null/undefined means peak tx/h x peak hours (no extra activity).
// It can't be below the peak itself, nor above what the daily total supplies
// between one peak and the next (a whole day when peaks are daily or more often).
export function checkPeak({ txPerDay, peakTxPerHour, peakHours, peaksPerDay, peakDayTx }) {
  const peaks = Math.max(peaksPerDay, 0);
  const hours = Math.max(peakHours, 0) * peaks;
  if (hours > 24 * (1 + 1e-9)) return { code: 'peaksExceedDay', message: PEAK_ERRORS.peaksExceedDay };
  if (Math.max(peakTxPerHour, 0) * hours > txPerDay * (1 + 1e-9)) return { code: 'peaksExceedDaily', message: PEAK_ERRORS.peaksExceedDaily };
  if (peakDayTx != null && peaks > 0) {
    const peakTx = Math.max(peakTxPerHour, 0) * Math.max(peakHours, 0);
    if (peakDayTx < peakTx * (1 - 1e-9)) return { code: 'peakDayBelowPeak', message: PEAK_ERRORS.peakDayBelowPeak };
    if (peakDayTx > txPerDay * Math.max(1, 1 / peaks) * (1 + 1e-9)) return { code: 'peakDayExceedsCycle', message: PEAK_ERRORS.peakDayExceedsCycle };
  }
  return null;
}

// ---- reservoir over a cycle -------------------------------------------------------
// A cycle (peak to peak) as segments [{ hours, burn }] (burn in DUST per hour).
// With N NIGHT the reservoir holds N x cap and refills at N x g per hour; in steady
// state it is full somewhere in the cycle, so its lowest point is N x cap minus the
// largest deficit (burn - N x g x hours) over any stretch of at most one cycle. The
// deficit is linear inside a segment, so only stretches between segment boundaries
// need checking.
function stretches(segments) {
  const n = segments.length, cycle = segments.reduce((a, x) => a + x.hours, 0), out = [];
  for (let i = 0; i < n; i++) {
    let hours = 0, burn = 0;
    for (let k = 0; k < n; k++) {
      const seg = segments[(i + k) % n];
      hours += seg.hours; burn += seg.burn * seg.hours;
      if (hours > cycle * (1 + 1e-12)) break;
      out.push({ start: i, count: k + 1, hours, burn });
    }
  }
  return out;
}
// Smallest N whose full reservoir covers every stretch: N >= burn / (cap + g x hours).
export function nightForCycle(segments, capPerNight, genPerNightPerHour) {
  return stretches(segments).reduce((m, x) => Math.max(m, x.burn / (capPerNight + genPerNightPerHour * x.hours)), 0);
}
// The stretch that drains the reservoir most at a given N, and how long it takes
// to refill afterwards (Infinity if it doesn't refill before the stretch recurs).
export function worstStretch(segments, genPerHour) {
  let worst = { deficit: 0, hours: 0, start: 0, count: 0 };
  for (const x of stretches(segments)) {
    const deficit = x.burn - genPerHour * x.hours;
    if (deficit > worst.deficit * (1 + 1e-9) + 1e-12) worst = { ...x, deficit };
  }
  if (worst.deficit <= 0) return { ...worst, refillHours: 0, refillPerHour: genPerHour - (segments[0]?.burn ?? 0), gapHours: Infinity };
  const n = segments.length, cycle = segments.reduce((a, x) => a + x.hours, 0);
  const gapHours = cycle - worst.hours;
  let left = worst.deficit, t = 0, refillHours = Infinity;
  for (let k = 0; k < n - worst.count; k++) {
    const seg = segments[(worst.start + worst.count + k) % n], net = genPerHour - seg.burn;
    if (net > 0 && left <= net * seg.hours * (1 + 1e-9) + 1e-12) { refillHours = t + Math.min(left / net, seg.hours); break; }
    left -= net * seg.hours; t += seg.hours;
  }
  const next = segments[(worst.start + worst.count) % n];
  return { ...worst, refillHours, refillPerHour: genPerHour - next.burn, gapHours };
}

export function budget({ rows, price, factors, dust, bufferPct, nightUsd, peakTxPerHour, peakHours, inflightSeconds, utxosPerWallet = 1, peaksPerDay = 1, peakDayTx = null }) {
  const { capPerNight: DUST_CAP_PER_NIGHT, perNightPerDay: DUST_PER_NIGHT_PER_DAY } = dustRates(dust);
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
  // Inconsistent peak inputs: no sizing at all, rather than a number built on them.
  const peakError = checkPeak({ txPerDay, peakTxPerHour, peakHours, peaksPerDay, peakDayTx });
  if (peakError) return { valid: false, error: peakError, txPerDay, peakTxPerDay: Math.max(peakTxPerHour, 0) * Math.max(peakHours, 0) * Math.max(peaksPerDay, 0) };

  // ---- sizing ----------------------------------------------------------------
  // The peak is PART OF the daily total: rows' txPerDay already include the peak
  // transactions; the peak inputs only say how they bunch up. One cycle runs from
  // a peak to the next (24 / peaksPerDay hours) and carries txPerDay per day:
  //   - the peak: peakHours at peakTxPerHour;
  //   - by default every other hour of the cycle at one even off-peak rate;
  //   - with peakDayTx set (and peaks less often than daily), the rest of the
  //     peak's day carries peakDayTx minus the peak, and the rest of the cycle
  //     what is left. Left unset, nothing changes.
  const peaks = Math.max(peaksPerDay, 0);
  const peakHoursPerDay = Math.min(Math.max(peakHours, 0) * peaks, 24);
  const offPeakHours = 24 - peakHoursPerDay;
  const peakBurnPerHour = peakTxPerHour * avgFee;
  const peakTxPerDay = peakTxPerHour * peakHoursPerDay;
  const offPeakBurnPerHour = offPeakHours > 0 ? Math.max(0, dailyBurn - peakBurnPerHour * peakHoursPerDay) / offPeakHours : 0;
  // Gap between the end of one peak and the start of the next.
  const peakGapHours = peaks > 0 ? 24 / peaks - peakHours : Infinity;
  const genPerNightPerHour = DUST_PER_NIGHT_PER_DAY / 24;

  const cycleHours = peaks > 0 ? 24 / peaks : 24;
  const peakTx = Math.max(peakTxPerHour, 0) * Math.max(peakHours, 0);
  const peakDayDefault = peakTx;
  const peakDay = peakDayTx ?? peakDayDefault;
  const dayRestHours = Math.min(24, cycleHours) - Math.max(peakHours, 0);
  const restOfDayBurnPerHour = peakDayTx != null && cycleHours > 24 && dayRestHours > 0
    ? (peakDay - peakTx) * avgFee / dayRestHours : offPeakBurnPerHour;
  const peakDayBusier = peakDayTx != null && cycleHours > 24 && restOfDayBurnPerHour > offPeakBurnPerHour * (1 + 1e-9);
  const baseHours = cycleHours > 24 ? cycleHours - 24 : 0;
  const cycleBurn = dailyBurn * cycleHours / 24;
  const baseBurnPerHour = baseHours > 0
    ? Math.max(0, cycleBurn - peakBurnPerHour * Math.max(peakHours, 0) - restOfDayBurnPerHour * dayRestHours) / baseHours : 0;
  // Segments: the peak, the rest of its day, the rest of the cycle. With at most
  // three segments on a loop every pair is adjacent, so the order within the day
  // (before or after the peak) can't hide a worse stretch.
  const segments = peaks > 0 && peakHours > 0
    ? [
      { hours: Math.max(peakHours, 0), burn: peakBurnPerHour },
      { hours: dayRestHours, burn: restOfDayBurnPerHour },
      ...(baseHours > 0 ? [{ hours: baseHours, burn: baseBurnPerHour }] : []),
    ].filter((x) => x.hours > 0)
    : [{ hours: 24, burn: dailyBurn / 24 }];

  // Four amounts of NIGHT. The recommendation is the largest, times the safety
  // buffer, so it never triggers its own refill or reservoir warning.
  //  1. daily burn: generation matches burn over the day.
  const nightEquilibrium = dailyBurn / DUST_PER_NIGHT_PER_DAY;
  const buffer = 1 + bufferPct / 100;
  const nightForBurn = nightEquilibrium * buffer;
  //  2. daily peaks: the reservoir drained during a peak, (peakBurn - g) x peakHours,
  //     refills within the gap at (g - offPeakBurn), g = N x genPerNightPerHour:
  //       N >= (peakBurn x peakHours + gap x offPeakBurn) / (genPerNightPerHour x (gap + peakHours)).
  //     With evenly spaced peaks this equals the daily equilibrium exactly: each
  //     peak-to-peak cycle burns 1/peaks of the day, and generation over a cycle
  //     matches it. Kept as a guard.
  const nightForRefill = peaks > 0 && peakHours > 0 && peakBurnPerHour > 0
    ? (peakGapHours > 0
      ? (peakBurnPerHour * peakHours + peakGapHours * offPeakBurnPerHour) / (genPerNightPerHour * (peakGapHours + peakHours))
      : peakBurnPerHour / genPerNightPerHour) // back-to-back peaks: generation must keep up
    : 0;
  //  3. peak size: a full reservoir must last the whole peak,
  //       N x cap >= (peakBurn - N x genPerNightPerHour) x peakHours.
  const nightForReservoir = peakHours > 0 && peakBurnPerHour > 0
    ? peakBurnPerHour * peakHours / (DUST_CAP_PER_NIGHT + genPerNightPerHour * peakHours)
    : 0;
  //  4. peak day: a full reservoir must last every stretch of the cycle, the whole
  //     busy day included, counting what it generates meanwhile. Without a busier
  //     peak day this is never more than 3 or the equilibrium.
  const nightForPeakDay = nightForCycle(segments, DUST_CAP_PER_NIGHT, genPerNightPerHour);
  const candidates = [['daily burn', nightEquilibrium], ['daily peaks', nightForRefill], ['peak size', nightForReservoir], ['peak day', nightForPeakDay]];
  const [sizedBy, nightUnbuffered] = candidates.reduce((best, c) => (c[1] > best[1] * (1 + 1e-9) ? c : best));
  const nightRecommended = nightUnbuffered * buffer;
  const reservoirDust = nightRecommended * DUST_CAP_PER_NIGHT;
  const dailyGeneration = nightRecommended * DUST_PER_NIGHT_PER_DAY;

  // Burst: a full reservoir absorbs spending above the generation rate.
  const generationPerHour = dailyGeneration / 24;
  // (a drain within rounding of zero is no drain: peak burn equal to generation)
  const rawDrain = peakBurnPerHour - generationPerHour;
  const netDrainPerHour = rawDrain > 1e-9 * Math.max(peakBurnPerHour, generationPerHour) ? rawDrain : 0;
  const burstHoursCovered = netDrainPerHour > 0 ? reservoirDust / netDrainPerHour : Infinity;
  // What the cycle's worst stretch takes from the reservoir (the peak, or the
  // whole peak day when it is busier), and the refill from what follows it.
  const worst = worstStretch(segments, generationPerHour);
  const peakDrain = worst.deficit > 1e-9 * Math.max(cycleBurn, 1e-12) ? worst.deficit : 0;
  const nightForPeak = peakDrain > 0 ? peakDrain / DUST_CAP_PER_NIGHT : 0; // NIGHT of reservoir the peak uses
  const surplusPerDay = dailyGeneration - dailyBurn;
  const refillPerHour = peakDrain > 0 ? worst.refillPerHour : generationPerHour - offPeakBurnPerHour;
  const refillHours = peakDrain <= 0 ? 0 : worst.refillHours;
  const noSurplus = peakDrain > 0 && !Number.isFinite(refillHours);
  const refillGapHours = peakDrain > 0 ? worst.gapHours : peakGapHours;
  const refillBeforeNextPeak = peakDrain <= 0 || (Number.isFinite(refillHours) && refillHours <= refillGapHours * (1 + 1e-9) + 1e-9);
  const reservoirLow = reservoirDust - peakDrain; // lowest point in steady state

  // Concurrency. Wallet SDK 2 books the DUST coin a transaction spends as soon as
  // it is built (dust-wallet pendingDust, tracked by the facade's transaction
  // lifecycle service) until a block spends it, its TTL passes, or it is reverted.
  // Each registered NIGHT UTXO backs one DUST coin, so a wallet can have as many
  // transactions in flight as it has registered NIGHT UTXOs. Measured with SDK
  // 2.0.1 on a local devnet, 2026-12-06 (src/local_measurements.json): 5 coins, 5
  // transactions built and held, the 6th refused. Coin selection takes the
  // smallest coin first (dust-wallet chooseCoin), so UTXOs should be equal-sized.
  // Not yet measured: whether each cNIGHT UTXO on Cardano gets its own DUST coin.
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
    surplusPerDay, noSurplus, peakGapHours, refillBeforeNextPeak, refillPerHour,
    sizedBy, nightForBurn, nightForRefill, nightForReservoir, nightForPeakDay, nightUnbuffered,
    valid: true, peakTxPerDay, offPeakBurnPerHour, peakHoursPerDay,
    peakDay, peakDayDefault, peakDayBusier, restOfDayBurnPerHour, baseBurnPerHour, cycleHours, segments,
    refillGapHours, reservoirLow,
    runwayDaysNoGeneration: dailyBurn > 0 ? reservoirDust / dailyBurn : Infinity,
    peakBurnPerHour, generationPerHour, netDrainPerHour, burstHoursCovered, nightForPeak, peakDrain, refillHours,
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
