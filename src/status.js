// status.js -- data freshness for the page. The daily refresh pushes
// last_checked.json to the repo's `heartbeat` branch; the page fetches it from
// raw.githubusercontent.com at run time (no indexer calls from the browser).
//
// last_checked.json: { checkedAt, status: 'ok' | failure class, lastOkAt,
//   failingSince, verifiedTip: { height, time }, dataAsOf: { height, time } }

export const HEARTBEAT_URL = 'https://raw.githubusercontent.com/mbs-midnight/fee-estimator/heartbeat/last_checked.json';
export const STALE_DAYS = 3;

const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// The stamp's "data as of": the last time the daily check confirmed the
// parameters, falling back to the snapshot built into the page.
export function dataAsOf(heartbeat, params) {
  if (heartbeat?.lastOkAt) return { time: heartbeat.lastOkAt, height: heartbeat.lastOkTip?.height ?? params.height, verified: true };
  return { time: params.timestamp, height: params.height, verified: false };
}

// Which banner to show, if any. Classified failures show at once; anything
// else only once the last good check is more than STALE_DAYS old. With no
// heartbeat at all (fetch failed), no banner: the page can't tell.
export function banner(heartbeat, params, now = Date.now()) {
  if (!heartbeat) return null;
  const figures = day(dataAsOf(heartbeat, params).time);
  const since = day(heartbeat.failingSince ?? heartbeat.checkedAt);
  switch (heartbeat.status) {
    case 'source_unavailable':
      return { kind: 'source_unavailable', text: `The data source for this tool went offline on ${since}. Figures are from ${figures}; the DUST mechanics haven’t changed, but fees and the fee scenario may have.` };
    case 'schema_mismatch':
      return { kind: 'schema_mismatch', text: `The data source changed its format on ${since}, so this tool can’t refresh. Figures are from ${figures}; the DUST mechanics haven’t changed, but fees and the fee scenario may have.` };
    case 'upgrade_detected':
      return { kind: 'upgrade_detected', text: `Midnight’s ledger was upgraded around ${since}. Figures are from ${figures}, under the previous ledger, and may no longer match what the network charges.` };
    default: {
      const last = heartbeat.lastOkAt ? Date.parse(heartbeat.lastOkAt) : null;
      if (last != null && now - last <= STALE_DAYS * 86400000) return null;
      return { kind: 'stale', text: `These figures were last confirmed against mainnet on ${last != null ? day(heartbeat.lastOkAt) : 'an unknown date'}, more than ${STALE_DAYS} days ago. They may be out of date.` };
    }
  }
}

const fDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fAgo = (iso, now) => {
  const h = (now - Date.parse(iso)) / 3600000;
  return h < 1 ? 'under an hour ago' : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
};

// The header/footer stamp. With no heartbeat (loading, or the fetch failed)
// it falls back to the build-time snapshot without comment.
export function stampText(heartbeat, params, regimeStatement, now = Date.now()) {
  const asOf = dataAsOf(heartbeat, params);
  return [
    'Ledger 9',
    `data as of ${fDate(asOf.time)}`,
    `block ${asOf.height.toLocaleString('en-US')}`,
    'refreshed daily',
    ...(heartbeat?.checkedAt ? [`last checked ${fAgo(heartbeat.checkedAt, now)}`] : []),
    regimeStatement,
  ].join(' · ');
}

// The footer's calibration line, from presets.json: the most recent preset
// refresh (an update, or a carried preset reconfirmed) and its block window.
export function calibrationLine(presetsData) {
  const measured = presetsData.presets.filter((p) => p.source.net === 'mainnet');
  const latest = measured
    .map((p) => ({ at: p.status?.reconfirmedAt ?? p.status?.updatedAt ?? presetsData.generatedAt, window: p.status?.window ?? presetsData.counts.range }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const [a, b] = latest.window;
  return `Fees modeled from ${measured.length} measured mainnet transaction shapes, last refreshed ${fDate(latest.at)} (blocks ${a.toLocaleString('en-US')}–${b.toLocaleString('en-US')}); each checked against the fee mainnet charged.`;
}
