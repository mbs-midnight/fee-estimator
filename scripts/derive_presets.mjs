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
// Usage: npm run presets
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const data = (f) => join(here, '..', 'data', f);
const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];

const params = JSON.parse(readFileSync(data('mainnet_params.json'), 'utf8'));
const history = JSON.parse(readFileSync(data('mainnet_param_history.json'), 'utf8'));
const rows = readFileSync(data('scan/shapes_mainnet_l9.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((r) => !r.error && r.result !== 'FAILURE');
const lim = params.block_limits_ps_bytes;

const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => Number(BigInt(a.fee) - BigInt(b.fee)));
  return s[Math.floor(s.length / 2)];
};
const need = (r, label) => { if (!r) throw new Error(`no mainnet transaction for ${label}`); return r; };
const calls = rows.filter((r) => r.class.startsWith('call'));
const familyOf = (r) => r.family ?? r.class;
const families = new Map();
for (const r of calls) { const k = familyOf(r); if (!families.has(k)) families.set(k, []); families.get(k).push(r); }

// Contract-call families with enough members to be a pattern, not a one-off.
const MIN_FAMILY = 50;
const big = [...families.entries()].filter(([, l]) => l.length >= MIN_FAMILY)
  .map(([k, l]) => ({ k, l, med: median(l) }));
const cheapest = big.filter((f) => !/\+/.test(f.k)).sort((a, b) => Number(BigInt(a.med.fee) - BigInt(b.med.fee)))[0];
const dominant = [...big].sort((a, b) => b.l.length - a.l.length)[0];
const heaviest = [...big].sort((a, b) => b.med.abs.bytes_written - a.med.abs.bytes_written)[0];

const frac = (r) => Object.fromEntries(DIMS.map((d) => [d, r.abs[d] / lim[d]]));
const preset = (id, label, group, r, note, extra = {}) => ({
  id, label, group,
  source: {
    net: 'mainnet', height: r.height, hash: r.hash, bytes: r.bytes, bytesWritten: r.abs.bytes_written,
    kind: r.kind, class: r.class, family: r.family,
    feeSpeck: r.fee, exactFeeSpeck: r.exactFee,
    price: r.price, factors: r.factors,
  },
  frac: frac(r),
  note,
  ...extra,
});

const transfers12 = rows.filter((r) => r.class === 'transfer_guaranteed' && r.unshieldedInputs === 1 && r.unshieldedOutputs === 2);
const shielded = rows.filter((r) => r.class === 'shielded');
const deploys = rows.filter((r) => r.class === 'deploy');
const c2c = rows.filter((r) => r.class.includes('c2c'));
const events = rows.filter((r) => r.class === 'call+event');
const fmtN = (n) => n.toLocaleString('en-US');

const presets = [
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
  preset('deploy', 'Contract deployment', 'contract', need(median(deploys), 'deploy'),
    `Median of ${deploys.length} mainnet deployments. Ledger 9.1.0.1 charges each deploy for its full initial state.`),
];

// Fee regime over the ledger-9 period, from the parameter history.
const hs = [...history.history].sort((a, b) => a.height - b.height);
const iso = (t) => new Date(t < 1e12 ? t * 1000 : t).toISOString().slice(0, 16) + 'Z';
const regimes = [];
for (const s of hs) {
  const last = regimes[regimes.length - 1];
  if (!last || last.dominant !== s.dominant) regimes.push({ dominant: s.dominant, fromHeight: s.height, from: iso(s.timestamp), samples: 0, atClamp: 0 });
  const cur = regimes[regimes.length - 1];
  cur.samples++; if (s.nonMaxAtClamp.every(Boolean)) cur.atClamp++;
}
// Fold the short flips right after the upgrade into one "settling" period.
const longRegimes = regimes.filter((r) => r.samples >= 20);
const current = longRegimes[longRegimes.length - 1];
const scanPriceAbove = rows.filter((r) => r.price > params.min_block_price);
// The two long regimes a sponsor should plan against, each with the clamp
// factor set it settles at (the most common exact-at-clamp sample).
const toFactors = (f) => ({ read: f[0], compute: f[1], block: f[2], write: f[3] });
const clampSet = (from, to) => {
  const at = hs.filter((s) => s.height >= from && (to == null || s.height < to) && s.nonMaxAtClamp.every(Boolean));
  const m = new Map();
  for (const s of at) { const k = JSON.stringify(s.factors); m.set(k, (m.get(k) ?? 0) + 1); }
  return toFactors(JSON.parse([...m.entries()].sort((a, b) => b[1] - a[1])[0][0]));
};
const blockRegime = longRegimes.find((r) => r.dominant === 'block');
const nextAfter = (r) => longRegimes[longRegimes.indexOf(r) + 1];
const feeRegimes = [
  { id: 'write', label: 'Write-dominant', from: current.from.slice(0, 10), to: null, fromHeight: current.fromHeight,
    dominant: current.dominant, factors: clampSet(current.fromHeight, null), current: true },
  ...(blockRegime ? [{ id: 'block', label: 'Block-usage-dominant', from: blockRegime.from.slice(0, 10),
    to: nextAfter(blockRegime)?.from.slice(0, 10) ?? null, fromHeight: blockRegime.fromHeight,
    dominant: 'block', factors: clampSet(blockRegime.fromHeight, nextAfter(blockRegime)?.fromHeight), current: false }] : []),
];

const regime = {
  statement: `price at min_block_price; factors at the cost_dimension_min_ratio clamp, ${current.dominant} dominant (since ${current.from.slice(0, 10)})`,
  priceAtFloor: `${history.priceAtFloor} of ${history.samples} samples (every ${history.step} blocks from ${history.from} to ${history.to}); in the ${fmtN(rows.length)} scanned transactions, ${scanPriceAbove.length} were priced above the floor (max ${Math.max(...rows.map((r) => r.price)).toFixed(3)})`,
  factorRegimes: longRegimes.map((r) => ({ dominant: r.dominant, fromHeight: r.fromHeight, from: r.from, samples: r.samples, samplesExactlyAtClamp: r.atClamp })),
  note: 'The clamp pins every factor except the dominant one at cost_dimension_min_ratio (0.25) of the dominant, then all four are normalized to average 1: 4/7 and 16/7. Which dimension dominates has changed once since the upgrade.',
};

const out = {
  generatedAt: new Date().toISOString(),
  ledger: 'ledger 9 (9.1.0.x); decoded with ' + params.decoder,
  params: {
    network: 'mainnet', height: params.block.height, timestamp: params.block.iso,
    overallPrice: params.fee_prices.overall_price,
    minBlockPrice: params.min_block_price,
    priceAdjustmentA: params.price_adjustment_a_parameter,
    costDimensionMinRatio: params.cost_dimension_min_ratio,
    costModelFactors: params.cost_model_factors,
    liveFactors: {
      read: params.fee_prices.read_factor, compute: params.fee_prices.compute_factor,
      block: params.fee_prices.block_usage_factor, write: params.fee_prices.write_factor,
    },
    regime,
  },
  dims: DIMS,
  blockLimits: lim,
  // Default factors: the current regime's clamp set. The live factors at the
  // stamped block are in params.liveFactors (they wobble a few tenths of a
  // percent off the clamp between blocks).
  feeFactors: feeRegimes[0].factors,
  feeRegimes,
  counts: {
    mainnet: rows.length,
    range: [Math.min(...rows.map((r) => r.height)), Math.max(...rows.map((r) => r.height))],
    byClass: rows.reduce((m, r) => ((m[r.class] = (m[r.class] ?? 0) + 1), m), {}),
  },
  presets,
};
writeFileSync(join(here, '..', 'src', 'presets.json'), JSON.stringify(out, null, 2) + '\n');

// The rows the presets cite, so the calibration is checkable without the full
// (git-ignored) scan.
const cited = new Set(presets.map((p) => p.source.hash));
writeFileSync(data('mainnet_l9_cited.jsonl'), rows.filter((r) => cited.has(r.hash)).map((r) => JSON.stringify(r)).join('\n') + '\n');

// Record the regime in the parameter dump too.
writeFileSync(data('mainnet_params.json'), JSON.stringify({ ...params, regime }, null, 2) + '\n');

console.log(`wrote src/presets.json: ${presets.length} presets from ${fmtN(rows.length)} mainnet transactions`);
for (const p of presets) console.log(`  ${p.id.padEnd(20)} h=${p.source.height} ${String(p.source.bytes).padStart(6)} B written=${String(p.source.bytesWritten).padStart(5)} charged=${(Number(p.source.feeSpeck) / 1e15).toFixed(4)} ${p.source.family ?? p.source.class}`);
console.log('regime:', regime.statement);
