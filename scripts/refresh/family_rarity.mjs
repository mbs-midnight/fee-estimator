// family_rarity.mjs -- count each preset's family per 6,000-block scan window
// and set preset.refresh: rare (median under 50 per window) refreshes at >= 5
// transactions, common at >= 50.
//
// Windows: the full scan chunks in data/scan/ (git-ignored) plus any extra
// chunk paths given as arguments. Calls are matched by entry points + segment
// (chunks scanned before address capture carry no addresses); rows that carry
// addresses are matched by the exact family key. Shielded transfers in older
// scans (no input/output counts) are matched by segment only, which can
// overcount a 1-in-2-out family.
//
// Usage: node scripts/refresh/family_rarity.mjs [extra-chunk.jsonl ...]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { familyKey, callSegment } from '../lib/txshape.mjs';
import { THRESHOLDS } from './lib.mjs';

const P = JSON.parse(readFileSync('src/presets.json', 'utf8'));
const files = [
  ...readdirSync('data/scan').filter((f) => /^l9_\d+_\d+\.jsonl$/.test(f)).map((f) => join('data/scan', f)),
  ...process.argv.slice(2),
].filter((f) => { const [, a, b] = f.match(/l9_(\d+)_(\d+)\.jsonl$/); return Number(b) - Number(a) + 1 === 6000; });

const keyOf = (r) => {
  if (r.actions?.some((a) => a.address)) return familyKey(r.shape, r.actions).key;
  // No addresses: entry points + segment for calls, shape keys otherwise.
  if (r.shape.calls.length) return `calls:${r.shape.calls.map((c) => c.entry).join('+')}:${callSegment(r.shape)}`;
  // Older scans have no shielded input/output counts: match by segment only.
  if (r.shape.shieldedInputs === undefined && (r.shape.shieldedGuaranteed || r.shape.shieldedFallible)) return `shielded-any:${r.shape.shieldedFallible ? 'fallible' : 'guaranteed'}`;
  return familyKey(r.shape, (r.kind ?? '').split(',').filter((k) => k && k !== 'transfer').map((k) => ({ __typename: k }))).key;
};
const looseKey = (p) => {
  if (p.familyKey.startsWith('shielded:')) return `shielded-any:${p.familyKey.split(':').pop()}`;
  if (!p.familyKey.startsWith('call:')) return p.familyKey;
  const seg = p.familyKey.split(':').pop();
  return `calls:${p.familyLabel.replace(/ \((guaranteed|fallible)\)$/, '').split(' + ').join('+')}:${seg}`;
};

const windows = [];
for (const f of files) {
  const counts = new Map();
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l);
    if (r.error || r.result === 'FAILURE' || !r.shape) continue;
    const k = keyOf(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  windows.push({ file: f.split('/').pop(), counts });
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
for (const p of P.presets) {
  const c = windows.map((w) => w.counts.get(p.familyKey) ?? w.counts.get(looseKey(p)) ?? 0);
  const med = median(c);
  const rare = med < THRESHOLDS.rareBelowPer6000;
  p.refresh = {
    minCount: rare ? THRESHOLDS.minFamilyRare : THRESHOLDS.minFamily, rare,
    rarity: { medianPer6000Blocks: med, windowCounts: c, windows: windows.map((w) => w.file.replace(/\.jsonl$/, '')),
      basis: 'calls matched by entry points + segment (exact family key where the scan has addresses); shielded by segment where the scan has no input/output counts; other types by shape' },
  };
  console.log(`${p.id.padEnd(20)} ${JSON.stringify(c).padEnd(22)} median ${String(med).padEnd(6)} ${rare ? 'RARE   -> refresh at >= 5' : 'common -> refresh at >= 50'}`);
}
writeFileSync('src/presets.json', JSON.stringify(P, null, 2) + '\n');
