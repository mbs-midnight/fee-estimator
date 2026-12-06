// lib.mjs -- the refresh jobs' decision rules, as pure functions so they can be
// unit-tested without network access (scripts/refresh/lib.test.mjs).
import { classifyFactors, feeDust, FACTOR_DIMS } from '../../src/model.js';

// ---- thresholds (agreed 2026-12-05) -------------------------------------------
export const THRESHOLDS = {
  // Weekly gate over the fresh scan.
  modelVsExactMaxSpeck: 10,        // feeDust() vs Transaction.fees(), absolute
  exactVsChargedP99: 0.001,        // Transaction.fees() vs charged, relative
  exactVsChargedMax: 0.005,
  minTransactions: 300,
  maxDecodeErrors: 0,
  // Weekly churn: publish new presets only past these.
  presetFeeChange: 0.02,
  // Daily: what counts as a material change in the live parameters.
  priceChange: 0.01,
  settledTolerance: 0.01,
};

// The data source's announced end, and when to start reminding.
export const SOURCE_END = { hostPattern: /(^|\.)blockfrost\.io$/i, endsOn: '2027-01-31', remindFrom: '2027-01-20', name: 'the current indexer provider' };

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

// samples: [{ height, time, price, factors: {read, compute, block, write} }]
// -> the day's median price and factors, the dominant dimension (by majority),
//    and whether the factors were at the clamp all day, off it all day, or mixed.
export function summarizeSamples(samples, minRatio, tol = THRESHOLDS.settledTolerance) {
  const cls = samples.map((s) => ({ ...s, ...classifyFactors(s.factors, minRatio, tol) }));
  const votes = {};
  for (const c of cls) votes[c.dominant] = (votes[c.dominant] ?? 0) + 1;
  const dominant = Object.keys(votes).reduce((a, b) => (votes[a] >= votes[b] ? a : b));
  const ofDominant = cls.filter((c) => c.dominant === dominant);
  const settledN = ofDominant.filter((c) => c.settled).length;
  const sorted = [...cls].sort((a, b) => a.height - b.height);
  return {
    count: samples.length,
    fromHeight: sorted[0].height, toHeight: sorted[sorted.length - 1].height,
    medianPrice: median(samples.map((s) => s.price)),
    maxPrice: Math.max(...samples.map((s) => s.price)),
    medianFactors: Object.fromEntries(FACTOR_DIMS.map((d) => [d, median(samples.map((s) => s.factors[d]))])),
    dominant,
    dominantShare: ofDominant.length / cls.length,
    settledState: settledN === ofDominant.length ? 'settled' : settledN === 0 ? 'unsettled' : 'mixed',
    // first sampled block of the current dominant run, for a regime start
    runStart: (() => { let i = sorted.length - 1; while (i > 0 && sorted[i - 1].dominant === dominant) i--; return { height: sorted[i].height, time: sorted[i].time }; })(),
  };
}

// Extend the regime timeline with today's summary. A new regime starts when the
// dominant dimension changes for a clear majority of the day; the settled flag
// flips only when the whole day agrees (mixed days keep the previous flag).
export function nextRegimes(regimes, summary) {
  const list = regimes.map((r) => ({ ...r }));
  const cur = list[list.length - 1];
  const reasons = [];
  if (summary.dominant !== cur.dominant && summary.dominantShare >= 0.75) {
    cur.toHeight = summary.runStart.height; cur.to = summary.runStart.time;
    list.push({ dominant: summary.dominant, settled: summary.settledState === 'settled', fromHeight: summary.runStart.height, from: summary.runStart.time, toHeight: null, to: null, samples: summary.count });
    reasons.push(`dominant resource ${cur.dominant} -> ${summary.dominant}`);
  } else if (summary.dominant === cur.dominant && summary.settledState !== 'mixed') {
    const settled = summary.settledState === 'settled';
    if (settled !== cur.settled) { reasons.push(`factors ${settled ? 'settled at' : 'moved off'} the clamp`); cur.settled = settled; }
  }
  return { regimes: list, changed: reasons.length > 0, reasons };
}

// Governance parameters and the median price, against the committed snapshot.
const GOVERNANCE_KEYS = ['min_block_price', 'price_adjustment_a_parameter', 'cost_dimension_min_ratio', 'cost_model_factors',
  'block_limits_ps_bytes', 'limits', 'dust', 'cardano_to_midnight_bridge_fee_basis_points', 'c_to_m_bridge_min_amount', 'cost_model_hash'];
export function materialChange(committed, fresh) {
  const reasons = [];
  for (const k of GOVERNANCE_KEYS) {
    if (committed[k] === undefined && k === 'cost_model_hash') continue; // first run with the hash
    if (JSON.stringify(committed[k]) !== JSON.stringify(fresh[k])) reasons.push(`governance parameter ${k} changed`);
  }
  const was = committed.samples?.medianPrice ?? committed.fee_prices?.overall_price;
  const now = fresh.samples.medianPrice;
  if (Math.abs(now / was - 1) > THRESHOLDS.priceChange) reasons.push(`median price ${was} -> ${now}`);
  return reasons;
}

// Weekly gate over data/mainnet_l9_summary.json.
export function gate(summary, t = THRESHOLDS) {
  const f = summary.fees ?? {};
  const failures = [];
  if ((summary.decodeErrors ?? 0) > t.maxDecodeErrors) failures.push(`${summary.decodeErrors} transactions failed to decode`);
  if ((summary.kept ?? 0) < t.minTransactions) failures.push(`only ${summary.kept} costed transactions (need ${t.minTransactions})`);
  const mve = f.modelVsExactAbsSpeck?.max;
  if (!(mve <= t.modelVsExactMaxSpeck)) failures.push(`modeled vs Transaction.fees: max ${mve} SPECK (limit ${t.modelVsExactMaxSpeck})`);
  const p99 = f.exactVsCharged?.p99, max = f.exactVsCharged?.max;
  if (!(p99 < t.exactVsChargedP99)) failures.push(`exact vs charged p99 ${(p99 * 100).toFixed(4)}% (limit ${t.exactVsChargedP99 * 100}%)`);
  if (!(max < t.exactVsChargedMax)) failures.push(`exact vs charged max ${(max * 100).toFixed(4)}% (limit ${t.exactVsChargedMax * 100}%)`);
  return { pass: failures.length === 0, failures };
}

// Weekly churn: compare new presets with the committed ones at the same price
// and factors, so only shape changes count.
export function churn(oldPresets, newPresets, price, factors, t = THRESHOLDS) {
  const reasons = [];
  const oldById = new Map(oldPresets.presets.map((p) => [p.id, p]));
  const newById = new Map(newPresets.presets.map((p) => [p.id, p]));
  for (const [id, o] of oldById) {
    const n = newById.get(id);
    if (!n) { reasons.push(`${id}: no longer found (family gone or below ${newPresets.minFamily ?? 50})`); continue; }
    const a = feeDust(o.frac, price, factors), b = feeDust(n.frac, price, factors);
    if (Math.abs(b / a - 1) > t.presetFeeChange) reasons.push(`${id}: ${a.toFixed(4)} -> ${b.toFixed(4)} DUST (${((b / a - 1) * 100).toFixed(1)}%)`);
  }
  for (const id of newById.keys()) if (!oldById.has(id)) reasons.push(`${id}: new preset`);
  return { changed: reasons.length > 0, reasons };
}

// Reminder to switch providers before the announced end date.
export function sourceEndReminder(todayIso, sourceHost, cfg = SOURCE_END) {
  if (!cfg.hostPattern.test(sourceHost)) return null;
  if (todayIso.slice(0, 10) < cfg.remindFrom) return null;
  const days = Math.round((Date.parse(cfg.endsOn) - Date.parse(todayIso.slice(0, 10))) / 86400000);
  return { endsOn: cfg.endsOn, daysLeft: days, message: `INDEXER_URL still points at ${sourceHost}, which shuts down on ${cfg.endsOn} (${days} days). Switch INDEXER_URL (and INDEXER_AUTH_HEADER / INDEXER_AUTH_VALUE) to a replacement that serves the indexer v4 schema.` };
}
