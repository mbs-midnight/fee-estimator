// build_params.mjs -- write src/params.json, everything the page needs about the
// live network, from data/mainnet_params.json and data/regimes.json.
//
// Scenarios: "current" comes from the live factors: the clamp set for the
// dominant dimension if the factors sit at the clamp, otherwise the day's median
// live factors, labeled unsettled. A what-if is generated for every other
// dimension from cost_dimension_min_ratio; those mainnet has actually been in
// carry their dates.
//
// Usage: node scripts/refresh/build_params.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { clampFactors, classifyFactors, FACTOR_DIMS } from '../../src/model.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));

export function buildParams(p, regimes, inflightProxy = null) {
  const minRatio = p.cost_dimension_min_ratio;
  const tip = { read: p.fee_prices.read_factor, compute: p.fee_prices.compute_factor, block: p.fee_prices.block_usage_factor, write: p.fee_prices.write_factor };
  const live = p.samples?.medianFactors ?? tip;
  const cls = classifyFactors(live, minRatio);
  const lastRegime = regimes[regimes.length - 1];
  // The daily job's verdict (whole-day agreement) wins over a single snapshot.
  const settled = p.samples ? lastRegime.dominant === cls.dominant && lastRegime.settled : cls.settled;
  const price = p.samples?.medianPrice ?? p.fee_prices.overall_price;

  const periods = (dim) => regimes.filter((r) => r.dominant === dim && r.settled).map((r) => ({ from: r.from, to: r.to }));
  const scenarios = [
    {
      id: cls.dominant, dominant: cls.dominant, current: true, settled,
      factors: settled ? clampFactors(cls.dominant, minRatio) : live,
      since: lastRegime.dominant === cls.dominant ? lastRegime.from : null,
    },
    ...FACTOR_DIMS.filter((d) => d !== cls.dominant).map((d) => ({
      id: d, dominant: d, current: false, settled: true, factors: clampFactors(d, minRatio), periods: periods(d),
    })),
  ];
  return {
    generatedAt: new Date().toISOString(),
    network: 'mainnet',
    ledger: 'ledger 9 (9.1.0.x)',
    decoder: p.decoder,
    height: p.block.height,
    timestamp: p.block.iso,
    protocolVersion: p.block.protocolVersion,
    // The page's default price: the day's median (a single block can spike).
    overallPrice: price,
    tipPrice: p.fee_prices.overall_price,
    priceAboveFloor: price > p.min_block_price * 1.001,
    minBlockPrice: p.min_block_price,
    priceAdjustmentA: p.price_adjustment_a_parameter,
    costDimensionMinRatio: minRatio,
    costModelFactors: p.cost_model_factors,
    blockLimits: p.block_limits_ps_bytes,
    // Average block time over the last 1,000 blocks, measured from mainnet block timestamps.
    blockTimeS: p.block_time?.seconds ?? null,
    // Mainnet p90 of DUST-spend ctime -> inclusion for contract calls (weekly scan):
    // an upper bound on time in flight (includes the wallet's sync lag).
    inflightProxy: inflightProxy ? { p90S: inflightProxy.p90S, medianS: inflightProxy.medianS, n: inflightProxy.n, window: inflightProxy.window } : null,
    blockTime: p.block_time ?? null,
    // DUST parameters as decoded from mainnet ledgerParameters (governance can change them).
    dust: {
      nightDustRatio: p.dust.night_dust_ratio, generationDecayRate: p.dust.generation_decay_rate,
      dustGracePeriodS: p.dust.dust_grace_period_s, timeToCapS: p.dust.time_to_cap_s,
    },
    liveFactors: live,
    tipFactors: tip,
    samples: p.samples ? { count: p.samples.count, fromHeight: p.samples.fromHeight, toHeight: p.samples.toHeight } : null,
    scenarios,
    regimes,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const proxy = existsSync(join(root, 'data/inflight_proxy.json')) ? read('data/inflight_proxy.json') : null;
  const out = buildParams(read('data/mainnet_params.json'), read('data/regimes.json').regimes, proxy);
  writeFileSync(join(root, 'src', 'params.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`wrote src/params.json: block ${out.height}, price ${out.overallPrice}, current ${out.scenarios[0].dominant}${out.scenarios[0].settled ? '' : ' (unsettled)'}`);
}
