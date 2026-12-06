// init_regimes.mjs -- seed data/regimes.json from data/mainnet_param_history.json
// (one sample every 400 blocks since the ledger-9 boundary). Run once; the daily
// job maintains the file afterwards. Flips shorter than 20 samples (~2 h) are
// folded into the period before them.
import { readFileSync, writeFileSync } from 'node:fs';
import { classifyFactors } from '../../src/model.js';

const h = JSON.parse(readFileSync('data/mainnet_param_history.json', 'utf8'));
const p = JSON.parse(readFileSync('data/mainnet_params.json', 'utf8'));
const iso = (t) => new Date(t < 1e12 ? t * 1000 : t).toISOString();
const samples = [...h.history].sort((a, b) => a.height - b.height).map((s) => {
  const f = { read: s.factors[0], compute: s.factors[1], block: s.factors[2], write: s.factors[3] };
  return { height: s.height, time: iso(s.timestamp), ...classifyFactors(f, p.cost_dimension_min_ratio) };
});
let runs = [];
for (const s of samples) {
  const last = runs[runs.length - 1];
  if (last && last.dominant === s.dominant) { last.n++; last.settledN += s.settled ? 1 : 0; last.toHeight = s.height; last.to = s.time; }
  else runs.push({ dominant: s.dominant, fromHeight: s.height, from: s.time, toHeight: s.height, to: s.time, n: 1, settledN: s.settled ? 1 : 0 });
}
const merged = [];
for (const r of runs) {
  const last = merged[merged.length - 1];
  if (last && (r.n < 20 || last.dominant === r.dominant)) { last.n += r.n; last.settledN += r.settledN; last.toHeight = r.toHeight; last.to = r.to; continue; }
  merged.push({ ...r });
}
// A short run at the very start has nothing before it: fold it into the next.
while (merged.length > 1 && merged[0].n < 20) {
  const [a, b] = merged;
  merged.splice(0, 2, { ...b, fromHeight: a.fromHeight, from: a.from, n: a.n + b.n, settledN: a.settledN + b.settledN });
}
// A short flip that was folded in can leave two neighbours with the same dominant.
const regimes = [];
for (const r of merged) {
  const last = regimes[regimes.length - 1];
  if (last && last.dominant === r.dominant) { last.n += r.n; last.settledN += r.settledN; last.toHeight = r.toHeight; last.to = r.to; }
  else regimes.push(r);
}
const out = regimes.map((r, i) => ({
  dominant: r.dominant,
  settled: r.settledN / r.n >= 0.5,
  fromHeight: r.fromHeight, from: r.from,
  toHeight: i < regimes.length - 1 ? regimes[i + 1].fromHeight : null,
  to: i < regimes.length - 1 ? regimes[i + 1].from : null,
  samples: r.n,
}));
writeFileSync('data/regimes.json', JSON.stringify({ note: 'Fee-factor regimes on mainnet since the ledger-9 upgrade. Seeded from data/mainnet_param_history.json by scripts/refresh/init_regimes.mjs; maintained by the daily refresh. A regime is settled when the non-dominant factors sit at cost_dimension_min_ratio x the dominant one (within 1%).', regimes: out }, null, 2) + '\n');
console.log(out);
