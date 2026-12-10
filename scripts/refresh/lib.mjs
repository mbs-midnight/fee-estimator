// lib.mjs -- the refresh jobs' decision rules, as pure functions so they can be
// unit-tested without network access (scripts/refresh/lib.test.mjs).
import { classifyFactors, feeDust, FACTOR_DIMS } from '../../src/model.js';
import { approxBytes, APPROX_BYTES_RE } from '../../src/copy.js';

// ---- thresholds (agreed 2026-12-05) -------------------------------------------
export const THRESHOLDS = {
  // Weekly gate over the fresh scan.
  modelVsExactMaxSpeck: 10,        // feeDust() vs Transaction.fees(), absolute
  exactVsChargedP99: 0.001,        // Transaction.fees() vs charged, relative
  exactVsChargedMax: 0.005,
  minTransactions: 300,            // excluding DUST-spend-only transactions
  minFamily: 50,                   // a preset updates only from a family this large in the window...
  minFamilyRare: 5,                // ...or this large, for families rare by nature (preset.refresh.rare)
  rareBelowPer6000: 50,            // "rare by nature": median under this per 6,000 blocks
  missingRunsAlert: 3,             // weekly runs with zero family members before an issue
  maxDecodeErrors: 0,
  // Weekly churn: publish new presets only past these.
  presetFeeChange: 0.02,
  // A family thinner than this in the window that would move a preset by more
  // than thinFamilySwing is held: the old value stays and an issue asks a person
  // (a single unusual transaction can be the median of a handful). 2026-12-10.
  thinFamily: 20,
  thinFamilySwing: 0.25,
  // Daily: what counts as a material change in the live parameters.
  priceChange: 0.01,
  blockTimeChange: 0.02,           // average over the last 1,000 blocks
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
  const bt0 = committed.block_time?.seconds, bt1 = fresh.block_time?.seconds;
  if (bt1 && (!bt0 || Math.abs(bt1 / bt0 - 1) > THRESHOLDS.blockTimeChange)) reasons.push(`block time ${bt0 ?? 'unmeasured'} -> ${bt1} s`);
  return reasons;
}

// Weekly gate over data/mainnet_l9_summary.json.
export function gate(summary, t = THRESHOLDS) {
  const f = summary.fees ?? {};
  const failures = [];
  if ((summary.decodeErrors ?? 0) > t.maxDecodeErrors) failures.push(`${summary.decodeErrors} transactions failed to decode`);
  const real = summary.keptExcludingDustOnly;
  if (!(real >= t.minTransactions)) failures.push(`only ${real ?? 0} costed transactions excluding DUST-spend-only (need ${t.minTransactions})`);
  const mve = f.modelVsExactAbsSpeck?.max;
  if (!(mve <= t.modelVsExactMaxSpeck)) failures.push(`modeled vs Transaction.fees: max ${mve} SPECK (limit ${t.modelVsExactMaxSpeck})`);
  const p99 = f.exactVsCharged?.p99, max = f.exactVsCharged?.max;
  if (!(p99 < t.exactVsChargedP99)) failures.push(`exact vs charged p99 ${(p99 * 100).toFixed(4)}% (limit ${t.exactVsChargedP99 * 100}%)`);
  if (!(max < t.exactVsChargedMax)) failures.push(`exact vs charged max ${(max * 100).toFixed(4)}% (limit ${t.exactVsChargedMax * 100}%)`);
  return { pass: failures.length === 0, failures };
}

// The same fee checks over one family's rows, for a family about to update a
// preset. This is the per-family minimum: a family updates only with at least
// minFamily members that all pass.
export function familyGate(rows, t = THRESHOLDS, min = t.minFamily) {
  const failures = [];
  if (rows.length < min) failures.push(`${rows.length} transactions (need ${min})`);
  const ok = rows.filter((r) => /^\d+$/.test(r.exactFee ?? ''));
  if (ok.length < rows.length) failures.push(`${rows.length - ok.length} without Transaction.fees`);
  const mve = Math.max(0, ...ok.map((r) => Math.abs(Number(BigInt(r.modelFee) - BigInt(r.exactFee)))));
  if (mve > t.modelVsExactMaxSpeck) failures.push(`modeled vs exact max ${mve} SPECK`);
  const rel = ok.map((r) => Math.abs(Number(r.exactFee) / Number(r.fee) - 1)).sort((a, b) => a - b);
  const max = rel.length ? rel[rel.length - 1] : 0;
  const p99 = rel.length ? rel[Math.min(rel.length - 1, Math.floor(0.99 * rel.length))] : 0;
  if (!(max < t.exactVsChargedMax)) failures.push(`exact vs charged max ${(max * 100).toFixed(4)}%`);
  if (!(p99 < t.exactVsChargedP99)) failures.push(`exact vs charged p99 ${(p99 * 100).toFixed(4)}%`);
  return { pass: failures.length === 0, failures };
}

const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];
const fmtN = (n) => n.toLocaleString('en-US');

// Weekly preset update, family by family (each preset is pinned to a family).
//   >= the preset's threshold (refresh.minCount: 50, or 5 for families rare by
//     nature) in the window: the family must pass familyGate; its
//     median-fee transaction replaces the preset only if the fee, at the same
//     price and factors, moves > presetFeeChange. A preset that was carried
//     forward goes back to measured.
//   A family with fewer than thinFamily members whose median would move the
//     fee by more than thinFamilySwing is held instead: values unchanged, and a
//     "large swing on a thin family" issue lists the samples for a person.
//   refresh.fixed: a fixed reference (e.g. deploys, whose cost depends on each
//     contract's initial state); never refreshed from the window.
//   below it: the preset keeps its committed values and original source and
//     is marked carried forward. "Missing" means zero members (not merely below
//     the threshold); zero for missingRunsAlert consecutive
//     runs raises an alert (an issue), never a swap.
// `state` carries missing-run counts between runs (kept on the heartbeat
// branch, so counting doesn't cause commits).
export function updatePresets(committed, rows, state, { price, factors, now, window, t = THRESHOLDS }) {
  const lim = committed.blockLimits;
  const byFamily = new Map();
  for (const r of rows) {
    if (r.error || r.result === 'FAILURE' || !r.familyKey) continue;
    if (!byFamily.has(r.familyKey)) byFamily.set(r.familyKey, []);
    byFamily.get(r.familyKey).push(r);
  }
  const prevState = state?.presets ?? {};
  const out = JSON.parse(JSON.stringify(committed));
  const reasons = [], perPreset = [], failures = [], alerts = [], citedRows = [], swings = [];
  const newState = { updatedAt: now, window, presets: {} };
  for (const p of out.presets) {
    const fam = byFamily.get(p.familyKey) ?? [];
    const prev = prevState[p.id] ?? { missingRuns: 0 };
    const n = fam.length;
    // Per-preset threshold: rare-by-nature families refresh from fewer members.
    const min = p.refresh?.minCount ?? (p.refresh?.rare ? t.minFamilyRare : t.minFamily);
    const entry = { id: p.id, family: p.familyLabel, count: n, min };
    if (p.refresh?.fixed) {
      entry.action = 'fixed reference (not refreshed)';
      perPreset.push(entry);
      newState.presets[p.id] = { missingRuns: 0, lastCount: n };
      continue;
    }
    if (n >= min) {
      const g = familyGate(fam, t, min);
      if (!g.pass) {
        failures.push(`${p.id} (${p.familyLabel}): ${g.failures.join('; ')}`);
        entry.action = 'family gate failed';
        perPreset.push(entry);
        newState.presets[p.id] = { missingRuns: 0, lastCount: n };
        continue;
      }
      const cand = [...fam].sort((a, b) => Number(BigInt(a.fee) - BigInt(b.fee)))[Math.floor(n / 2)];
      const frac = Object.fromEntries(DIMS.map((d) => [d, cand.abs[d] / lim[d]]));
      const a = feeDust(p.frac, price, factors), b = feeDust(frac, price, factors);
      entry.delta = b / a - 1;
      if (Math.abs(entry.delta) > t.presetFeeChange && n < t.thinFamily && Math.abs(entry.delta) > t.thinFamilySwing) {
        entry.action = 'held: large swing on a thin family';
        swings.push({
          id: p.id, family: p.familyLabel, familyKey: p.familyKey, count: n, thinFamily: t.thinFamily, limit: t.thinFamilySwing,
          fromDust: a, toDust: b, delta: entry.delta, window, candidate: cand.hash,
          samples: [...fam].sort((x, y) => Number(BigInt(x.fee) - BigInt(y.fee))).map((r) => ({
            height: r.height, time: r.time, hash: r.hash, feeDust: Number(r.fee) / 1e15,
            feeTodayDust: feeDust(Object.fromEntries(DIMS.map((d) => [d, r.abs[d] / lim[d]])), price, factors),
            bytes: r.bytes, bytesWritten: r.abs.bytes_written, bytesChurned: r.abs.bytes_churned,
          })),
        });
        newState.presets[p.id] = { missingRuns: 0, lastCount: n, held: true };
        perPreset.push(entry);
        continue;
      }
      if (Math.abs(entry.delta) > t.presetFeeChange) {
        p.source = {
          ...p.source, net: 'mainnet', height: cand.height, time: cand.time, hash: cand.hash, bytes: cand.bytes,
          bytesWritten: cand.abs.bytes_written, kind: cand.kind, class: cand.class, family: cand.family, familySize: n,
          feeSpeck: cand.fee, exactFeeSpeck: cand.exactFee, price: cand.price, factors: cand.factors,
        };
        p.frac = frac;
        // Its "what this type is" line keeps the new source's bytes written.
        if (p.what) p.what = p.what.replace(APPROX_BYTES_RE, approxBytes(cand.abs.bytes_written));
        p.note = `Median-fee transaction of ${fmtN(n)} in its family (${p.familyLabel}) in blocks ${fmtN(window[0])}–${fmtN(window[1])}.`;
        p.status = { state: 'measured', updatedAt: now, window, familyCount: n };
        citedRows.push(cand);
        entry.action = 'updated';
        reasons.push(`${p.id}: ${a.toFixed(4)} -> ${b.toFixed(4)} DUST (${(entry.delta * 100).toFixed(1)}%)`);
      } else if (p.status?.state === 'carried') {
        const { carriedSince, ...rest } = p.status;
        p.status = { ...rest, state: 'measured', reconfirmedAt: now };
        entry.action = 'back to measured (within 2%)';
        reasons.push(`${p.id}: family back to ${n} (>= ${min}), within 2%`);
      } else {
        entry.action = 'kept (within 2%)';
      }
      newState.presets[p.id] = { missingRuns: 0, lastCount: n };
    } else {
      const missingRuns = n === 0 ? (prev.missingRuns ?? 0) + 1 : 0;
      if (p.status?.state !== 'carried') {
        p.status = { ...(p.status ?? {}), state: 'carried', carriedSince: now };
        reasons.push(`${p.id}: carried forward (${n} in window, need ${min})`);
      }
      entry.action = 'carried forward';
      entry.missingRuns = missingRuns;
      if (missingRuns >= t.missingRunsAlert) alerts.push({ id: p.id, family: p.familyLabel, familyKey: p.familyKey, missingRuns });
      newState.presets[p.id] = { missingRuns, lastCount: n };
    }
    perPreset.push(entry);
  }
  return { presets: out, changed: reasons.length > 0, reasons, perPreset, familyGate: { pass: failures.length === 0, failures }, alerts, swings, state: newState, citedRows };
}

// The issue for a held swing (issues.mjs opens it; one per preset, commented on
// by later runs).
export function swingIssue(s, run) {
  const dust = (n) => n.toFixed(4);
  return {
    title: `Large swing on a thin family: ${s.id}`,
    body: [
      `The weekly refresh would move preset \`${s.id}\` (${s.family}) from ${dust(s.fromDust)} to ${dust(s.toDust)} DUST (${(s.delta * 100).toFixed(1)}%) at today's price and factors, from the median of only ${s.count} transactions in blocks ${fmtN(s.window[0])}–${fmtN(s.window[1])}. A family under ${s.thinFamily} members may not move a fee by more than ${s.limit * 100}% on its own.`,
      '', '**Not published.** The preset keeps its committed value. Decide whether the new median is representative (then update the preset by hand) or keep the old one.',
      '', "| Height | Transaction | Fee charged (DUST) | Fee at today's parameters (DUST) | Bytes | Bytes written | Bytes churned |", '|---|---|---|---|---|---|---|',
      ...s.samples.map((r) => `| ${r.height} | \`${r.hash.slice(0, 16)}…\`${r.hash === s.candidate ? ' (median)' : ''} | ${dust(r.feeDust)} | ${dust(r.feeTodayDust)} | ${r.bytes} | ${r.bytesWritten} | ${r.bytesChurned} |`),
      '', `Family key: \`${s.familyKey}\``, `Run: ${run}`,
    ].join('\n'),
  };
}

// Reminder to switch providers before the announced end date.
export function sourceEndReminder(todayIso, sourceHost, cfg = SOURCE_END) {
  if (!cfg.hostPattern.test(sourceHost)) return null;
  if (todayIso.slice(0, 10) < cfg.remindFrom) return null;
  const days = Math.round((Date.parse(cfg.endsOn) - Date.parse(todayIso.slice(0, 10))) / 86400000);
  return { endsOn: cfg.endsOn, daysLeft: days, message: `INDEXER_URL still points at ${sourceHost}, which shuts down on ${cfg.endsOn} (${days} days). Switch INDEXER_URL (and INDEXER_AUTH_HEADER / INDEXER_AUTH_VALUE) to a replacement that serves the indexer v4 schema.` };
}

// pin_families.mjs's step, without the network: pin each preset to the family of
// its source transaction. found(p) returns { key, label, time } for that source.
// Fixed references (deploys) keep their pin and status.
export function pinPresets(P, found) {
  for (const p of P.presets) {
    if (p.refresh?.fixed) continue;
    const f = found(p);
    p.familyKey = f.key;
    p.familyLabel = f.label;
    p.source.time = f.time;
    p.status = { state: 'measured', updatedAt: P.generatedAt, window: P.counts.range, familyCount: null };
  }
  return P;
}

// family_rarity.mjs's step, without the files: each preset's family count per
// 6,000-block window sets its refresh threshold. countOf(p, window) is that
// preset's count in one window. Fixed references (deploys) are not refreshed, so
// their refresh settings stay as they are.
export function assignRarity(P, windows, countOf, t = THRESHOLDS) {
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const out = [];
  for (const p of P.presets) {
    if (p.refresh?.fixed) continue;
    const c = windows.map((w) => countOf(p, w));
    const med = median(c);
    const rare = med < t.rareBelowPer6000;
    p.refresh = {
      minCount: rare ? t.minFamilyRare : t.minFamily, rare,
      rarity: { medianPer6000Blocks: med, windowCounts: c, windows: windows.map((w) => w.name),
        basis: 'calls matched by entry points + segment (exact family key where the scan has addresses); shielded by segment where the scan has no input/output counts; other types by shape' },
    };
    out.push({ id: p.id, counts: c, median: med, rare });
  }
  return out;
}
