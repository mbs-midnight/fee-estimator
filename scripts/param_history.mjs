// param_history.mjs -- sample mainnet ledgerParameters across the whole
// ledger-9 period, to state how often the price sat at min_block_price and the
// factors at the cost_dimension_min_ratio clamp. Writes data/mainnet_param_history.json.
//
// Usage: npm run param-history -- [step=400]
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, decodeParams, summarizeParams, statsLine } from './lib/chain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const step = Number(process.argv[2] ?? 400);
const meta = JSON.parse(readFileSync(join(here, '..', 'data', 'mainnet_params.json'), 'utf8'));
const first = meta.ledger9Boundary.firstLedger9Height;
const tip = (await gql('{ block { height } }')).block.height;

const heights = [];
for (let h = first; h <= tip; h += step) heights.push(h);
const samples = [];
for (let i = 0; i < heights.length; i += 8) {
  const hs = heights.slice(i, i + 8);
  const d = await gql(`{ ${hs.map((h, j) => `b${j}: block(offset:{height:${h}}) { height timestamp ledgerParameters }`).join(' ')} }`);
  for (const b of Object.values(d).filter(Boolean)) {
    const p = summarizeParams(decodeParams(b.ledgerParameters));
    const f = p.fee_prices;
    const max = Math.max(f.read_factor, f.compute_factor, f.block_usage_factor, f.write_factor);
    const atClamp = (x) => Math.abs(x / (max * p.cost_dimension_min_ratio) - 1) < 1e-9;
    samples.push({
      height: b.height, timestamp: b.timestamp, overall_price: f.overall_price,
      factors: [f.read_factor, f.compute_factor, f.block_usage_factor, f.write_factor],
      priceAtFloor: f.overall_price === p.min_block_price,
      nonMaxAtClamp: [f.read_factor, f.compute_factor, f.block_usage_factor, f.write_factor].filter((x) => x !== max).map(atClamp),
      dominant: ['read', 'compute', 'block', 'write'][[f.read_factor, f.compute_factor, f.block_usage_factor, f.write_factor].indexOf(max)],
      paramsChanged: p.min_block_price !== meta.min_block_price || p.cost_dimension_min_ratio !== meta.cost_dimension_min_ratio
        || p.price_adjustment_a_parameter !== meta.price_adjustment_a_parameter
        || JSON.stringify(p.block_limits_ps_bytes) !== JSON.stringify(meta.block_limits_ps_bytes)
        || JSON.stringify(p.cost_model_factors) !== JSON.stringify(meta.cost_model_factors),
    });
  }
}
const n = samples.length;
const out = {
  step, from: first, to: tip, samples: n,
  priceAtFloor: samples.filter((s) => s.priceAtFloor).length,
  maxPrice: Math.max(...samples.map((s) => s.overall_price)),
  allNonMaxFactorsAtClamp: samples.filter((s) => s.nonMaxAtClamp.every(Boolean)).length,
  dominantDimension: samples.reduce((m, s) => ((m[s.dominant] = (m[s.dominant] ?? 0) + 1), m), {}),
  maxBlockOverRead: Math.max(...samples.map((s) => s.factors[2] / s.factors[0])),
  governanceParamsChanged: samples.filter((s) => s.paramsChanged).map((s) => s.height),
  history: samples,
};
writeFileSync(join(here, '..', 'data', 'mainnet_param_history.json'), JSON.stringify(out) + '\n');
const { history, ...printable } = out;
console.log(JSON.stringify(printable, null, 2));
console.error(statsLine());
