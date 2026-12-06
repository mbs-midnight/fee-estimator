// analyze_scan.mjs -- merge data/scan/l9_*.jsonl into data/scan/shapes_mainnet_l9.jsonl (git-ignored)
// and report: transaction counts by class, failures dropped, the two fee
// comparisons (modeled vs exact, exact vs charged), and the fallible-segment
// netting check behind the 9.1.0.1 per-segment write pricing.
//
// Failed transactions are dropped the way the indexer counts them: SUCCESS and
// PARTIAL_SUCCESS stay, FAILURE goes.
//
// Usage: npm run analyze [-- l9_<from>_<to>.jsonl ...]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { classify } from './lib/txshape.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'data', 'scan');
const byHash = new Map();
// Optional arguments: the chunk files to use (default: every l9_*.jsonl in data/scan/).
const only = process.argv.slice(2);
for (const f of readdirSync(dir).filter((f) => /^l9_\d+_\d+\.jsonl$/.test(f) && (!only.length || only.includes(f)))) {
  for (const l of readFileSync(join(dir, f), 'utf8').split('\n')) if (l) { const r = JSON.parse(l); if (r.shape) r.class = classify(r.shape, r.kind); byHash.set(r.hash, r); }
}
const all = [...byHash.values()].sort((a, b) => a.height - b.height);
// The committed file is slimmed (per-transcript detail stays in data/scan/,
// which is git-ignored). family: the call's entry points, (F) = fallible transcript.
const slim = (r) => r.error ? { height: r.height, hash: r.hash, kind: r.kind, bytes: r.bytes, result: r.result, fee: r.fee, error: r.error } : ({
  height: r.height, time: r.time, hash: r.hash, kind: r.kind, class: r.class,
  familyKey: r.familyKey, familyLabel: r.familyLabel, dustCtime: r.dustCtime,
  family: r.shape.calls.map((c) => c.entry + (c.f ? '(F)' : '')).join('+') || undefined,
  bytes: r.bytes, result: r.result, fee: r.fee, exactFee: r.exactFee, modelFee: r.modelFee,
  abs: r.abs, price: r.price, factors: r.factors,
  unshieldedInputs: r.shape.unshieldedInputs, unshieldedOutputs: r.shape.unshieldedOutputs, dustSpends: r.shape.dustSpends,
  transcriptNet: r.netting.perSegment,
});
// The merged scan is large (~24 MB) and stays git-ignored in data/scan/; the
// committed record is data/mainnet_l9_summary.json plus the rows the presets
// cite (data/mainnet_l9_cited.jsonl, written by derive_presets.mjs).
writeFileSync(join(dir, 'shapes_mainnet_l9.jsonl'), all.map((r) => JSON.stringify(slim(r))).join('\n') + '\n');

const heights = all.map((r) => r.height);
const errors = all.filter((r) => r.error);
const failed = all.filter((r) => !r.error && r.result === 'FAILURE');
const ok = all.filter((r) => !r.error && r.result !== 'FAILURE');
const status = {};
for (const r of all) status[r.result ?? 'null'] = (status[r.result ?? 'null'] ?? 0) + 1;

const count = (rows, key) => {
  const m = {};
  for (const r of rows) m[key(r)] = (m[key(r)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
};

// Relative deltas, as |a/b - 1|.
const rel = (a, b) => Math.abs(Number(a) / Number(b) - 1);
const summary = (vals) => {
  const s = [...vals].sort((a, b) => a - b);
  if (!s.length) return null;
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, max: s[s.length - 1], p99: q(0.99), p50: q(0.5) };
};
const exactOk = ok.filter((r) => /^\d+$/.test(r.exactFee));
const modelVsExact = summary(exactOk.map((r) => rel(r.modelFee, r.exactFee)));
const exactVsCharged = summary(exactOk.map((r) => rel(r.exactFee, r.fee)));
const absSpeck = summary(exactOk.map((r) => Math.abs(Number(BigInt(r.modelFee) - BigInt(r.exactFee)))));
const exactEqCharged = exactOk.filter((r) => r.exactFee === r.fee).length;
const worst = (key) => [...exactOk].sort((a, b) => key(b) - key(a)).slice(0, 5)
  .map((r) => ({ height: r.height, hash: r.hash.slice(0, 16), class: r.class, fee: r.fee, exactFee: r.exactFee, modelFee: r.modelFee }));

// Step 2: transactions with a fallible segment whose transcripts both write and
// delete. perSegment != pooled means 9.1.0.1's per-segment netting changes the
// write charge for this transaction.
const fallibleWD = ok.filter((r) => (r.netting?.fallible ?? []).some((s) => s.w > 0 && s.d > 0));
const nettingDiffers = fallibleWD.filter((r) => r.netting.perSegment !== r.netting.pooled);
const step2 = fallibleWD.slice(0, 400).map((r) => ({
  height: r.height, hash: r.hash, class: r.class,
  fallible: r.netting.fallible, guaranteedSeg: r.shape.calls.filter((c) => c.g).map((c) => [c.g.bytes_written, c.g.bytes_deleted]),
  perSegment: r.netting.perSegment, pooled: r.netting.pooled, costBytesWritten: r.abs.bytes_written,
  fee: r.fee, exactFee: r.exactFee, modelFee: r.modelFee,
}));

// Was the price at the floor and were the factors at the clamp for every tx?
const prices = summary(ok.map((r) => r.price));
const writeOverRead = summary(ok.map((r) => r.factors.write / r.factors.read));
const blockOverRead = summary(ok.map((r) => r.factors.block / r.factors.read));

// DUST-spend ctime -> inclusion block time, by transaction type. Excludes failed
// transactions and the DUST-only traffic (data/dust_only_traffic.json fingerprint:
// one intent, one DUST spend, 3,283-3,285 bytes). Wallet SDK 2 dates a spend at
// the newest block it had synced, so this gap = wallet sync lag + build + prove +
// submit + inclusion: an upper bound on the in-flight time, not wall-clock.
const isDustOnlyTraffic = (r) => r.class === 'dust_spend_only' && r.bytes >= 3283 && r.bytes <= 3285;
const gaps = {};
for (const r of ok) {
  if (isDustOnlyTraffic(r) || !r.dustCtime || !r.time) continue;
  const g = (Date.parse(r.time) - Date.parse(r.dustCtime)) / 1000;
  if (!(g >= 0)) continue;
  (gaps[r.class] ??= []).push(g);
}
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const ctimeGap = Object.fromEntries(Object.entries(gaps).map(([k, xs]) => [k, { n: xs.length, medianS: pct(xs, 0.5), p90S: pct(xs, 0.9) }]));

const report = {
  range: { from: Math.min(...heights), to: Math.max(...heights) },
  rows: all.length, decodeErrors: errors.length, status, failedDropped: failed.length, kept: ok.length,
  // The gate's minimum counts real usage: DUST-spend-only transactions excluded.
  keptExcludingDustOnly: ok.filter((r) => r.class !== 'dust_spend_only').length,
  byFamily: count(ok.filter((r) => r.familyKey), (r) => r.familyKey),
  ctimeGap,
  byIndexerKind: count(ok, (r) => r.kind),
  byClass: count(ok, (r) => r.class),
  fees: { modelVsExact, modelVsExactAbsSpeck: absSpeck, exactVsCharged, exactEqualsCharged: `${exactEqCharged}/${exactOk.length}`,
    worstModelVsExact: worst((r) => rel(r.modelFee, r.exactFee)), worstExactVsCharged: worst((r) => rel(r.exactFee, r.fee)) },
  prices: { overall: prices, writeOverRead, blockOverRead },
  step2: { fallibleWriteAndDelete: fallibleWD.length, perSegmentDiffersFromPooled: nettingDiffers.length, examples: step2.slice(0, 5) },
  errorSamples: errors.slice(0, 5).map((r) => ({ height: r.height, kind: r.kind, error: r.error })),
};
writeFileSync(join(here, '..', 'data', 'mainnet_l9_summary.json'), JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
