// The API's names: every numeric response field says its unit, sizing.md documents
// every field by its current name, and the old parameter names still read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sizingMarkdown, responseFields } from './sizing.js';
import { ALIASES, NUMERIC } from './estimate.js';
import { respond } from '../api/estimate.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const md = sizingMarkdown(params, presets);

const UNIT_TOKENS = ['night', 'dust', 'speck', 'tx', 'seconds', 'hours', 'days', 'pct', 'usd', 'count'];
// Multi-word units, matched in the field's own name.
const UNIT_PATTERNS = [/PerFullBlock$/];
const hasUnit = (p) => { const name = p.split('.').pop().replace(/\[\]$/, ''); return words(name).some((w) => UNIT_TOKENS.includes(w)) || UNIT_PATTERNS.some((re) => re.test(name)); };
// Numbers that have no unit, by path; each says so in sizing.md's table.
const UNITLESS = new Set([
  'inputs.priceMultiple', // a multiple of the ledger's minimum price
  'parameters.factors.read', 'parameters.factors.compute', 'parameters.factors.block', 'parameters.factors.write', // fee multipliers
  'parameters.asOfBlock', // a block height, an identifier
]);

// Responses that between them carry every field: defaults, a peak day, a scaled
// peak (notes), warnings, a 422 and a 400.
const URLS = [
  '/api/estimate?tx=call_typical:1000&tx=transfer_guaranteed:200',
  '/api/estimate?tx=call_light:300&tx=shielded_transfer_2:200&peakTxPerHour=600&peakHours=3&peakCountPerDay=1/14&peakDayTx=5000',
  '/api/estimate?tx=call_light:200',
  '/api/estimate?tx=call_heavy_state:5000&peakTxPerHour=2000&peakHours=2&utxoCountPerWallet=100000&priceMultiple=3',
  '/api/estimate?tx=call_light:150&peakTxPerHour=300',
  '/api/estimate?tx=nope:5',
];
const responses = URLS.map((u) => respond(u));

// Every leaf: [path, value], arrays as `[]`.
function leaves(v, path = '') {
  if (Array.isArray(v)) return v.flatMap((x) => (x !== null && typeof x === 'object' ? leaves(x, `${path}[]`) : [[`${path}[]`, x]]));
  if (v !== null && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k));
  return [[path, v]];
}
const words = (name) => name.replace(/\[\]$/, '').split(/(?=[A-Z])/).map((w) => w.toLowerCase());
const all = responses.flatMap((r) => leaves(r.body));

test('the sample responses cover 200, 422 and 400, with warnings and notes', () => {
  assert.deepEqual(responses.map((r) => r.status), [200, 200, 200, 200, 422, 400]);
  assert.ok(responses[2].body.notes.length > 0, 'notes');
  assert.ok(responses[3].body.warnings.length > 0, 'warnings');
});

test('every numeric response field names its unit', () => {
  const numeric = [...new Map(all.filter(([, v]) => typeof v === 'number').map(([p]) => [p, p])).keys()];
  assert.ok(numeric.length > 40, `walked ${numeric.length} numeric fields`);
  const bad = numeric.filter((p) => !UNITLESS.has(p) && !hasUnit(p));
  assert.deepEqual(bad, [], `numeric fields without a unit (${UNIT_TOKENS.join(', ')}) in their name`);
  // peakDayTx is null unless given; its name is checked all the same.
  for (const p of all.filter(([, v]) => v === null).map(([p]) => p)) {
    assert.ok(hasUnit(p), p);
  }
});

test('the walker would catch a unitless name', () => {
  const bad = leaves({ constraints: { dailyBurn: 1, nightForDailyBurn: 1 }, wallets: { wallets: 2 } })
    .filter(([p, v]) => typeof v === 'number' && !hasUnit(p))
    .map(([p]) => p);
  assert.deepEqual(bad, ['constraints.dailyBurn', 'wallets.wallets']);
  assert.ok(hasUnit('parameters.overallPriceDustPerFullBlock') && hasUnit('reservoir.runwayDaysWithoutGeneration'));
  assert.ok(!hasUnit('parameters.overallPrice') && !hasUnit('reservoir.runway'));
});

test('sizing.md documents every response field by its current name, and no others', () => {
  const seen = new Set(all.map(([p]) => p).filter((p) => p !== 'commit'));
  const table = md.split('### Response fields')[1].split('\n## ')[0];
  const documented = new Set(table.split('\n').map((l) => /^\| `([^`]+)` \|/.exec(l)?.[1]).filter(Boolean));
  for (const p of seen) assert.ok(documented.has(p), `sizing.md documents ${p}`);
  // Nothing stale: every documented field appears in a response (commit only on the live site).
  for (const p of documented) assert.ok(seen.has(p) || p === 'commit', `${p} is still returned`);
  assert.deepEqual([...documented].sort(), responseFields(params, presets).map(([f]) => f).sort());
  for (const p of UNITLESS) assert.match(table, new RegExp(`\\| \`${p.replace(/[.[\]]/g, '\\$&')}\` \\| none`), `${p} is documented as unitless`);
});

test('old parameter names still read, are never written, and clash with the new ones', () => {
  for (const [old, now] of Object.entries(ALIASES)) assert.ok(NUMERIC.includes(now), now);
  const oldUrl = respond('/api/estimate?tx=call_light:300&peakPerHour=40&peaksPerDay=1/7&utxosPerWallet=4');
  const newUrl = respond('/api/estimate?tx=call_light:300&peakTxPerHour=40&peakCountPerDay=1/7&utxoCountPerWallet=4');
  assert.equal(oldUrl.status, 200);
  assert.deepEqual(oldUrl.body, newUrl.body);
  assert.equal(oldUrl.body.notes.length, 0, 'peakPerHour counts as a given peak');
  assert.match(oldUrl.body.pageUrl, /peakTxPerHour=40&peakCountPerDay=1\/7&utxoCountPerWallet=4/);
  assert.doesNotMatch(oldUrl.body.pageUrl, /peakPerHour|peaksPerDay|utxosPerWallet/);
  const both = respond('/api/estimate?tx=call_light:300&peakPerHour=40&peakTxPerHour=40');
  assert.equal(both.status, 400);
  assert.match(both.body.errors[0], /give only peakTxPerHour/);
  assert.match(respond('/api/estimate?tx=call_light:300&peaksPerDay=x').body.errors[0], /^peaksPerDay=x:/, 'errors name the parameter as given');
});

test('sizing.md and the page write only the new parameter names', () => {
  for (const old of Object.keys(ALIASES)) {
    const uses = md.split('\n').filter((l) => new RegExp(`\\b${old}\\b`).test(l));
    assert.ok(uses.every((l) => l.startsWith('**Older parameter names.**')), `${old} only in the aliases note: ${uses[0]}`);
  }
});

test('"deploy" still reads as the medium deploy preset, and is written back as deploy_medium', () => {
  const old = respond('/api/estimate?tx=deploy:3&tx=call_light:500');
  const now = respond('/api/estimate?tx=deploy_medium:3&tx=call_light:500');
  assert.equal(old.status, 200);
  assert.deepEqual(old.body, now.body);
  assert.match(old.body.pageUrl, /tx=deploy_medium:3/);
  assert.equal(old.body.feePerTransaction[0].presetId, 'deploy_medium');
});
