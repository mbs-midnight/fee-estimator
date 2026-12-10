// copy.js -- generated sentences for the fee-scenario section.

export const DIM_LABEL = { read: 'disk reads', compute: 'compute', block: 'block space', write: 'state writes' };
const PLURAL = { read: true, write: true };
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const range = (a, b) => {
  const [da, ma] = day(a).split(' '), [db, mb] = day(b).split(' ');
  return ma === mb ? `from ${da} to ${db} ${mb}` : `from ${day(a)} to ${day(b)}`;
};
const timesWord = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

// "Mainnet has switched once already: block space was the bottleneck from 8 to
// 22 Nov, then state writes." Built from the regime history (settled regimes
// only), showing at most the `keep` most recent switches. Empty if none yet.
export function switchHistory(regimes, keep = 2) {
  const settled = regimes.filter((r) => r.settled);
  const switches = settled.length - 1;
  if (switches < 1) return '';
  const shown = settled.slice(-(Math.min(switches, keep) + 1));
  const past = shown.slice(0, -1).map((r, i) => {
    const to = shown[i + 1].from;
    const verb = PLURAL[r.dominant] ? 'were' : 'was';
    return i === 0 ? `${DIM_LABEL[r.dominant]} ${verb} the bottleneck ${range(r.from, to)}` : `${DIM_LABEL[r.dominant]} ${range(r.from, to)}`;
  });
  const now = DIM_LABEL[shown[shown.length - 1].dominant];
  return `Mainnet has switched ${timesWord(switches)} already: ${past.join(', ')}, then ${now}.`;
}

// The object of "so ... costs about X DUST" for a scenario's dominant resource.
export function fullBlockPhrase(dominant) {
  switch (dominant) {
    case 'write': return 'a full block of state writes costs';
    case 'block': return 'filling a whole block’s space costs';
    case 'read': return 'filling a whole block’s reads costs';
    case 'compute': return 'filling a whole block’s compute costs';
    default: return `a full block of ${DIM_LABEL[dominant] ?? dominant} costs`;
  }
}

// The numbers behind "Mainnet today". Nothing is typed in:
//   floor, 4x ratio    params.json (min_block_price, cost_dimension_min_ratio),
//                      rewritten by the daily refresh on any governance change
//   price, dominant    the heartbeat's last-day median when a healthy heartbeat
//                      loaded (it can be newer than this build); else params.json
//   typical call fee   presets.json's call_typical shape, priced at that price
//                      and the factors for that resource (clamp set if settled)
export function mainnetToday({ params, presets, heartbeat, feeDust, clampFactors }) {
  const live = heartbeat?.status === 'ok' && heartbeat.live ? heartbeat.live : null;
  const current = params.scenarios.find((s) => s.current);
  const floor = params.minBlockPrice;
  const price = live?.medianPrice ?? params.overallPrice;
  const dominant = live?.dominant ?? current.dominant;
  const settled = live ? live.settledState !== 'unsettled' : current.settled;
  const factors = dominant === current.dominant ? current.factors
    : settled ? clampFactors(dominant, params.costDimensionMinRatio) : params.liveFactors;
  const call = presets.presets.find((p) => p.id === 'call_typical');
  return {
    floor,
    price,
    aboveFloor: price > floor * 1.001,
    ratio: 1 / params.costDimensionMinRatio,
    dominant,
    settled,
    typicalCallDust: call ? feeDust(call.frac, price, factors) : null,
    source: live ? 'heartbeat' : 'build',
  };
}

// One line on deploy sizes (page and sizing.md): a deployment pays for the
// contract's whole initial state, so the three reference sizes differ by ~7x.
export function deployScaleLine(presets, fee) {
  const sizes = presets.filter((p) => p.id.startsWith('deploy_'));
  if (!sizes.length) return null;
  const kb = (b) => (b / 1000).toFixed(1);
  return `Deploy cost scales with the contract's initial state (bytes written): ${sizes.map((p) => `${p.id.replace('deploy_', '')} (~${kb(p.source.bytesWritten)} KB) about ${fee(p).toFixed(1)} DUST`).join(', ')}.`;
}

// "~400 B" or "~7.4 KB": the bytes of state a preset writes, as its `what` line
// in presets.json says it. The daily refresh rewrites the figure when it re-pins a
// preset (scripts/refresh/lib.mjs), and a test checks every line against its source.
export const approxBytes = (n) => (n < 1000 ? `~${Math.round(n / 100) * 100} B` : `~${(n / 1000).toFixed(1)} KB`);
export const APPROX_BYTES_RE = /~\d+(?:\.\d)? K?B/;
