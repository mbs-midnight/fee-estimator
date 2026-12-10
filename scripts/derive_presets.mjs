// derive_presets.mjs -- build src/presets.json from ledger-9 mainnet
// transactions (data/scan/shapes_mainnet_l9.jsonl, written by analyze_scan.mjs;
// git-ignored, rebuild with npm run scan / npm run analyze).
//
// Every preset is one real mainnet transaction: the median-fee member of a
// family of transactions. Its five cost dimensions are stored as fractions of
// the block limits; the fee is computed at run time by src/model.js, so a
// price scenario re-prices every preset consistently.
//
// Each source also carries what the chain charged, Transaction.fees() at its
// parent block's parameters, and those parameters' price and factors, so the
// test can compare like with like.
//
// Failed transactions (indexer status FAILURE) are excluded; SUCCESS and
// PARTIAL_SUCCESS count.
//
// The ledger-8 and pre-9.1 stagenet data that v3 was built from is kept in
// data/archive/ and not used here.
//
// Bootstrap only (picks presets by rule from a full scan). The weekly refresh
// updates presets family by family instead; after a re-bootstrap, run
// scripts/refresh/pin_families.mjs to pin each preset to its family, then
// scripts/refresh/family_rarity.mjs for its refresh threshold.
//
// Fixed references (refresh.fixed: the three deploy sizes, small, medium and
// large) are not picked by rule: they are carried from the committed
// presets.json unchanged. So is a derived preset's pin when its source is the
// same transaction as before. Every preset's "what this type is" line comes from
// PRESET_WHAT in src/copy.js.
// Usage: npm run presets
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { presetWhat } from '../src/copy.js';

const here = dirname(fileURLToPath(import.meta.url));
const data = (f) => join(here, '..', 'data', f);
export const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];
// Contract-call families with enough members to be a pattern, not a one-off.
export const MIN_FAMILY = 50;

const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => Number(BigInt(a.fee) - BigInt(b.fee)));
  return s[Math.floor(s.length / 2)];
};
const need = (r, label) => { if (!r) throw new Error(`no mainnet transaction for ${label}`); return r; };
const fmtN = (n) => n.toLocaleString('en-US');

// rows: the scan's transactions (failed ones are dropped here); params: data/mainnet_params.json;
// committed: the current src/presets.json. Returns the new presets.json and the
// rows its presets cite.
export function derivePresets({ rows: all, params, committed, now = new Date().toISOString() }) {
  const rows = all.filter((r) => !r.error && r.result !== 'FAILURE');
  const lim = params.block_limits_ps_bytes;
  const calls = rows.filter((r) => r.class.startsWith('call'));
  const familyOf = (r) => r.family ?? r.class;
  const families = new Map();
  for (const r of calls) { const k = familyOf(r); if (!families.has(k)) families.set(k, []); families.get(k).push(r); }

  const big = [...families.entries()].filter(([, l]) => l.length >= MIN_FAMILY).map(([k, l]) => ({ k, l, med: median(l) }));
  if (!big.length) throw new Error(`no contract-call family with at least ${MIN_FAMILY} calls`);
  const cheapest = big.filter((f) => !/\+/.test(f.k)).sort((a, b) => Number(BigInt(a.med.fee) - BigInt(b.med.fee)))[0];
  const dominant = [...big].sort((a, b) => b.l.length - a.l.length)[0];
  const heaviest = [...big].sort((a, b) => b.med.abs.bytes_written - a.med.abs.bytes_written)[0];

  const before = Object.fromEntries((committed?.presets ?? []).map((p) => [p.id, p]));
  const frac = (r) => Object.fromEntries(DIMS.map((d) => [d, r.abs[d] / lim[d]]));
  const preset = (id, label, group, r, note) => {
    const p = {
      id, label, what: presetWhat(id, r.abs.bytes_written), group,
      source: {
        net: 'mainnet', height: r.height, hash: r.hash, bytes: r.bytes, bytesWritten: r.abs.bytes_written,
        kind: r.kind, class: r.class, family: r.family,
        familySize: r.family ? (families.get(r.family)?.length ?? null) : null,
        feeSpeck: r.fee, exactFeeSpeck: r.exactFee,
        price: r.price, factors: r.factors,
      },
      frac: frac(r),
      note,
    };
    // Same source transaction as before: its pin, status and threshold still hold.
    const old = before[id];
    if (old && old.source?.hash === r.hash) {
      if (old.source.time) p.source.time = old.source.time;
      for (const k of ['familyKey', 'familyLabel', 'status', 'refresh']) if (old[k] !== undefined) p[k] = old[k];
    } else if (old?.refresh) p.refresh = old.refresh; // the threshold until family_rarity.mjs runs again
    return p;
  };

  const transfers12 = rows.filter((r) => r.class === 'transfer_guaranteed' && r.unshieldedInputs === 1 && r.unshieldedOutputs === 2);
  const shielded = rows.filter((r) => r.class === 'shielded');
  const c2c = rows.filter((r) => r.class.includes('c2c'));
  const events = rows.filter((r) => r.class === 'call+event');

  const derived = [
    preset('transfer_guaranteed', 'Unshielded transfer', 'transfer', need(median(transfers12), 'transfer'),
      `1 input, 2 outputs, one DUST spend, guaranteed segment. Median of ${transfers12.length} such transfers.`),
    preset('call_light', 'Contract call, light', 'contract', cheapest.med,
      `The cheapest contract-call family on mainnet with at least ${MIN_FAMILY} calls (entry point ${cheapest.k}, ${fmtN(cheapest.l.length)} calls)`
      + (dominant.k === cheapest.k ? `, which is also mainnet's busiest: ${fmtN(cheapest.l.length)} of ${fmtN(calls.length)} calls.` : '.')),
    preset('call_typical', 'Contract call, typical', 'contract', need(median(calls), 'call_typical'),
      `Median-fee contract call across ${fmtN(calls.length)} mainnet calls.`),
    // v3's call_mainnet is folded into call_light when the busiest family is also the cheapest.
    ...(dominant.k === cheapest.k ? [] : [preset('call_mainnet', 'Contract call, mainnet’s busiest entry point', 'contract', dominant.med,
      `Median of the most frequent call family on mainnet (entry point ${dominant.k}): ${fmtN(dominant.l.length)} of ${fmtN(calls.length)} calls.`)]),
    preset('call_heavy_state', 'Contract call, heavy state write', 'contract', heaviest.med,
      `Median of the call family that writes the most state (entry point ${heaviest.k}, ${fmtN(heaviest.l.length)} calls). Writes, not the proof, set its fee.`),
    preset('call_c2c', 'Contract-to-contract call (emits an event)', 'contract', need(median(c2c), 'c2c'),
      `One contract calling another in the same transaction; the callee emits an event. Median of ${c2c.length} on mainnet. Cheap because the calls delete more state than they write.`),
    preset('call_event', 'Contract call that emits an event', 'contract', need(median(events), 'event'),
      `A single call whose transcript emits an event (a ledger-9 log op). Median of ${events.length} on mainnet.`),
    // Checked by hand for the median (block 3,750,770): 1 shielded input, 2 outputs, fallible offer.
    preset('shielded_transfer_2', 'Shielded transfer, 2 outputs', 'transfer', need(median(shielded), 'shielded'),
      `1 shielded input, 2 outputs, in a fallible offer. Median of ${shielded.length} shielded transfers on mainnet; the proofs make them ~30 KB.`),
  ];
  // The fixed references, exactly as committed (the deploy sizes, chosen by cluster, not by rule).
  const fixed = (committed?.presets ?? []).filter((p) => p.refresh?.fixed);
  if (!fixed.some((p) => p.id.startsWith('deploy_'))) throw new Error('the committed presets.json has no fixed deploy presets to carry');
  const presets = [...derived.filter((p) => !fixed.some((f) => f.id === p.id)), ...fixed];

  // Live parameters (price, factors, regimes) live in src/params.json, built by
  // scripts/refresh/build_params.mjs, so the daily refresh can update them
  // without a scan.
  const out = {
    generatedAt: now,
    ledger: 'ledger 9 (9.1.0.x); decoded with ' + params.decoder,
    dims: DIMS,
    blockLimits: lim,
    minFamily: MIN_FAMILY,
    counts: {
      mainnet: rows.length,
      range: [Math.min(...rows.map((r) => r.height)), Math.max(...rows.map((r) => r.height))],
      byClass: rows.reduce((m, r) => ((m[r.class] = (m[r.class] ?? 0) + 1), m), {}),
    },
    presets,
    ...(committed?.refreshRule ? { refreshRule: committed.refreshRule } : {}),
  };
  // The rows the presets cite, so the calibration is checkable without the full
  // (git-ignored) scan.
  const cited = new Set(presets.map((p) => p.source.hash));
  return { out, cited: rows.filter((r) => cited.has(r.hash)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const params = JSON.parse(readFileSync(data('mainnet_params.json'), 'utf8'));
  const rows = readFileSync(data('scan/shapes_mainnet_l9.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const presetsPath = join(here, '..', 'src', 'presets.json');
  const committed = JSON.parse(readFileSync(presetsPath, 'utf8'));
  const { out, cited } = derivePresets({ rows, params, committed });
  writeFileSync(presetsPath, JSON.stringify(out, null, 2) + '\n');
  writeFileSync(data('mainnet_l9_cited.jsonl'), cited.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`wrote src/presets.json: ${out.presets.length} presets from ${fmtN(out.counts.mainnet)} mainnet transactions`);
  for (const p of out.presets) console.log(`  ${p.id.padEnd(20)} h=${p.source.height} ${String(p.source.bytes).padStart(6)} B written=${String(p.source.bytesWritten).padStart(5)} charged=${(Number(p.source.feeSpeck) / 1e15).toFixed(4)} ${p.source.family ?? p.source.class}${p.refresh?.fixed ? ' (fixed, carried)' : ''}`);
}
