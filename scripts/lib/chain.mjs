// chain.mjs -- shared helpers for the mainnet scripts: indexer access and
// ledger-9 parameter decoding. Ported from ../load-test (netparams.mjs,
// decompose_v8.mjs, stagenet/decompose_all.mjs) to use this repo's own
// @midnightntwrk/ledger-v9 instead of absolute paths into another project.
//
// Data source. Any indexer that serves the Midnight indexer v4 GraphQL schema:
//   INDEXER_URL           GraphQL endpoint (required in CI; keep tokens out of it)
//   INDEXER_AUTH_HEADER   optional header name for auth, e.g. project_id (Blockfrost)
//   INDEXER_AUTH_VALUE    that header's value (a secret)
// For local runs, BLOCKFROST_PROJECT_ID alone is accepted as a shortcut for the
// Blockfrost mainnet endpoint with a project_id header. The Midnight-hosted
// mainnet indexer was retired on 2026-10-09 (410 ENDPOINT_DECOMMISSIONED).
import * as ledger from '@midnightntwrk/ledger-v9';
import { createHash } from 'node:crypto';

export { ledger };

const BLOCKFROST_MAINNET = 'https://midnight-mainnet.blockfrost.io/api/v0';

export function source() {
  const env = process.env;
  if (env.INDEXER_URL) {
    const headerName = env.INDEXER_AUTH_HEADER || null;
    if (headerName && !env.INDEXER_AUTH_VALUE) throw new SourceUnavailable('INDEXER_AUTH_HEADER is set but INDEXER_AUTH_VALUE is empty');
    return { url: env.INDEXER_URL, headers: headerName ? { [headerName]: env.INDEXER_AUTH_VALUE } : {} };
  }
  if (env.MIDNIGHT_INDEXER_URL) return { url: env.MIDNIGHT_INDEXER_URL, headers: {} };
  if (env.BLOCKFROST_PROJECT_ID) return { url: BLOCKFROST_MAINNET, headers: { project_id: env.BLOCKFROST_PROJECT_ID } };
  throw new SourceUnavailable('no data source configured: set INDEXER_URL (and INDEXER_AUTH_HEADER / INDEXER_AUTH_VALUE if it needs auth)');
}
export const indexerUrl = () => source().url;

// Never print the full URL or headers: either may carry a token.
export function indexerLabel() {
  const u = new URL(source().url);
  return u.host + u.pathname;
}

// Failure classes, used by the refresh jobs to decide what the page and the
// issue tracker are told. Anything else is unclassified.
export class SourceUnavailable extends Error { constructor(m) { super(m); this.name = 'SourceUnavailable'; this.failureClass = 'source_unavailable'; } }
export class SchemaMismatch extends Error { constructor(m) { super(m); this.name = 'SchemaMismatch'; this.failureClass = 'schema_mismatch'; } }
// The server answered with GraphQL errors and no data (a bad argument, a limit):
// deterministic, so not retried, and not a source outage. Unclassified.
export class QueryRejected extends Error { constructor(m) { super(m); this.name = 'QueryRejected'; this.failureClass = null; } }
export class UpgradeDetected extends Error { constructor(m) { super(m); this.name = 'UpgradeDetected'; this.failureClass = 'upgrade_detected'; } }

// Request accounting, so a run can report how much indexer quota it used.
export const stats = { requests: 0, retries: 0, byStatus: {} };
export function statsLine() {
  return `requests=${stats.requests} retries=${stats.retries} status=${JSON.stringify(stats.byStatus)}`;
}

const SCHEMA_ERROR = /Unknown (field|type|argument)|Cannot query field|Unknown fragment|is not defined by type|Field .* argument .* of type .* is required|did you mean/i;

// POST a GraphQL query.
//   401/403/404/410             -> SourceUnavailable at once (retrying won't help)
//   429, 5xx, network errors    -> retried with backoff (honouring Retry-After),
//                                  then SourceUnavailable
//   a non-JSON 200              -> SourceUnavailable (an HTML error page, a parked domain)
//   GraphQL validation errors   -> SchemaMismatch at once
export async function gql(query, { tries = 8, baseMs = 1000, maxMs = 60000 } = {}) {
  const { url, headers } = source();
  let last;
  for (let a = 0; a < tries; a++) {
    let wait = Math.min(maxMs, baseMs * 2 ** a) * (0.5 + Math.random());
    try {
      stats.requests++;
      let r;
      try {
        r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ query }) });
      } catch (e) {
        const code = e?.cause?.code ?? e?.code;
        throw Object.assign(new Error(`network error ${code ?? ''}: ${String(e?.cause?.message ?? e.message).slice(0, 120)}`), { network: true, code });
      }
      stats.byStatus[r.status] = (stats.byStatus[r.status] ?? 0) + 1;
      const text = await r.text();
      if ([401, 403, 404, 410].includes(r.status)) throw new SourceUnavailable(`HTTP ${r.status}: ${text.slice(0, 200)}`);
      if (r.status === 429 || r.status >= 500) {
        const ra = Number(r.headers.get('retry-after'));
        if (ra > 0) wait = Math.min(maxMs, ra * 1000);
        throw new Error(`HTTP ${r.status}: ${text.slice(0, 160)}`);
      }
      let j;
      try { j = JSON.parse(text); } catch { throw new SourceUnavailable(`HTTP ${r.status}, not JSON: ${text.slice(0, 160)}`); }
      if (r.status >= 400) throw new SourceUnavailable(`HTTP ${r.status}: ${text.slice(0, 200)}`);
      if (j.errors) {
        const msg = JSON.stringify(j.errors).slice(0, 300);
        if (SCHEMA_ERROR.test(msg)) throw new SchemaMismatch(`GraphQL validation: ${msg}`);
        if (!j.data) throw new QueryRejected(`GraphQL error: ${msg}`);
        console.error('graphql partial errors:', msg.slice(0, 200));
      }
      return j.data;
    } catch (e) {
      if (e instanceof SourceUnavailable || e instanceof SchemaMismatch || e instanceof QueryRejected) throw e;
      last = e;
      if (a < tries - 1) {
        stats.retries++;
        console.error(`retry ${a + 1}/${tries - 1} in ${Math.round(wait)} ms: ${String(e.message).slice(0, 120)}`);
        await new Promise((res) => setTimeout(res, wait));
      }
    }
  }
  throw new SourceUnavailable(`gave up after ${tries} attempts: ${String(last?.message ?? last).slice(0, 200)}`);
}

// Raw response headers of a trivial query, for the preflight version check.
export async function probeHeaders() {
  stats.requests++;
  const { url, headers } = source();
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ query: '{ __typename }' }) });
  stats.byStatus[r.status] = (stats.byStatus[r.status] ?? 0) + 1;
  await r.text();
  return Object.fromEntries(r.headers.entries());
}

export const hexToBytes = (h) => Uint8Array.from(h.match(/.{2}/g).map((x) => parseInt(x, 16)));

export function decodeParams(hex) {
  return ledger.LedgerParameters.deserialize(hexToBytes(hex));
}

// Block limits, read exactly through normalizeFullness rather than by parsing
// toString(): the Debug output of SyntheticCost omits some fields (in 1.0.2 it
// drops read_time from block_limits), which silently broke the old regex.
export function blockLimits(params) {
  const probe = (scale) => {
    const n = params.normalizeFullness({
      readTime: BigInt(Math.round(scale.read_time)),
      computeTime: BigInt(Math.round(scale.compute_time)),
      blockUsage: BigInt(Math.round(scale.block_usage)),
      bytesWritten: BigInt(Math.round(scale.bytes_written)),
      bytesChurned: BigInt(Math.round(scale.bytes_churned)),
    });
    return {
      read_time: scale.read_time / n.readTime,
      compute_time: scale.compute_time / n.computeTime,
      block_usage: scale.block_usage / n.blockUsage,
      bytes_written: scale.bytes_written / n.bytesWritten,
      bytes_churned: scale.bytes_churned / n.bytesChurned,
    };
  };
  // Pass 1 with tiny numerators (below any plausible limit), pass 2 at about
  // half the estimated limit for full precision.
  const rough = probe({ read_time: 1e6, compute_time: 1e6, block_usage: 10, bytes_written: 10, bytes_churned: 10 });
  const fine = probe(Object.fromEntries(Object.entries(rough).map(([k, v]) => [k, Math.max(1, Math.floor(v / 2))])));
  return Object.fromEntries(Object.entries(fine).map(([k, v]) => [k, Math.round(v)]));
}

// Scalar parameters that the wasm API exposes only through toString().
// FixedPoint prints as `name: FixedPoint(x)`.
function fixedPoint(s, name) {
  const m = s.match(new RegExp(`${name}: FixedPoint\\(([-0-9.e]+)\\)`));
  if (!m) throw new Error(`parameter ${name} not found in LedgerParameters.toString()`);
  return Number(m[1]);
}
function integer(s, name) {
  const m = s.match(new RegExp(`${name}: ([0-9]+)`));
  return m ? Number(m[1]) : null;
}
function duration(s, name) {
  const m = s.match(new RegExp(`${name}: ([0-9.]+)(s|ms|µs|μs|ns|ps)`));
  if (!m) return null;
  return Number(m[1]) * { s: 1e12, ms: 1e9, 'µs': 1e6, 'μs': 1e6, ns: 1e3, ps: 1 }[m[2]];
}

export function summarizeParams(params) {
  const s = params.toString();
  const fp = params.feePrices;
  const d = params.dust;
  return {
    fee_prices: {
      overall_price: fp.overallPrice,
      read_factor: fp.readFactor,
      compute_factor: fp.computeFactor,
      block_usage_factor: fp.blockUsageFactor,
      write_factor: fp.writeFactor,
    },
    min_block_price: fixedPoint(s, 'min_block_price'),
    price_adjustment_a_parameter: fixedPoint(s, 'price_adjustment_a_parameter'),
    cost_dimension_min_ratio: fixedPoint(s, 'cost_dimension_min_ratio'),
    max_price_adjustment: params.maxPriceAdjustment(),
    cost_model_factors: {
      validation_factor: fixedPoint(s, 'validation_factor'),
      guaranteed_factor: fixedPoint(s, 'guaranteed_factor'),
      fallible_factor: fixedPoint(s, 'fallible_factor'),
    },
    block_limits_ps_bytes: blockLimits(params),
    limits: {
      transaction_byte_limit: integer(s, 'transaction_byte_limit'),
      time_to_dismiss_per_byte_ps: duration(s, 'time_to_dismiss_per_byte'),
      min_time_to_dismiss_ps: duration(s, 'min_time_to_dismiss'),
      block_withdrawal_minimum_multiple: fixedPoint(s, 'block_withdrawal_minimum_multiple'),
    },
    dust: {
      night_dust_ratio: Number(d.nightDustRatio),
      generation_decay_rate: Number(d.generationDecayRate),
      dust_grace_period_s: Number(d.dustGracePeriodSeconds),
      time_to_cap_s: Number(d.timeToCapSeconds),
    },
    // Fingerprint of the per-operation cost model (runtime costs, baseline, the
    // three compute factors). It changes only by governance.
    cost_model_hash: createHash('sha256').update(params.transactionCostModel.toString()).digest('hex').slice(0, 16),
    cardano_to_midnight_bridge_fee_basis_points: integer(s, 'cardano_to_midnight_bridge_fee_basis_points'),
    c_to_m_bridge_min_amount: integer(s, 'c_to_m_bridge_min_amount'),
  };
}
