import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { budget } from './model.js';
import { sizingMarkdown, llmsTxt, EXAMPLE, num } from './sizing.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const md = sizingMarkdown(params, presets);

// The example's output rows, parsed back out of the markdown.
const rows = Object.fromEntries(md.split('## Worked example')[1].split('\n')
  .filter((l) => l.startsWith('| ') && !l.startsWith('| Output') && !l.startsWith('|---'))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim().replace(/\*\*/g, '')))
  .map(([k, v, u]) => [k, { v, u }]));

test('sizing.md: the worked example matches budget() for the same inputs', () => {
  // Rebuilt here from EXAMPLE and the JSON files, not through sizing.js's helper.
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  const b = budget({
    rows: EXAMPLE.rows.map((r) => ({ frac: by[r.presetId].frac, txPerDay: r.txPerDay })),
    price: params.overallPrice, factors: params.scenarios.find((s) => s.current).factors, dust: params.dust,
    bufferPct: EXAMPLE.bufferPct, nightUsd: 0, peakTxPerHour: EXAMPLE.peakTxPerHour, peakHours: EXAMPLE.peakHours,
    peaksPerDay: EXAMPLE.peaksPerDay, inflightSeconds: params.inflightProxy.p90S, utxosPerWallet: EXAMPLE.utxosPerWallet,
  });
  const expect = {
    'Transactions per day': num(b.txPerDay, 0), 'Average fee': num(b.avgFee, 4), 'Daily burn': num(b.dailyBurn, 2),
    'Equilibrium (daily burn)': num(b.nightEquilibrium, 2), 'Daily burn + buffer': num(b.nightForBurn, 2),
    'Peak refill': num(b.nightForRefill, 2), 'Reservoir lasts the peak': num(b.nightForReservoir, 2),
    'Recommended holding': num(b.nightRecommended, 2), 'Full reservoir': num(b.reservoirDust, 2),
    'Transactions in flight at peak': num(b.concurrent, 0), 'Wallets': num(b.walletsNeeded, 0),
    'NIGHT per UTXO': num(b.nightPerUtxo, 2), 'DUST per UTXO when full': num(b.utxoReservoirDust, 2),
  };
  assert.deepEqual(Object.keys(rows).sort(), Object.keys(expect).sort());
  for (const [k, v] of Object.entries(expect)) assert.equal(rows[k].v, v, k);
  assert.match(rows['Recommended holding'].u, new RegExp(`sized by: ${b.sizedBy}`));
  // And the inputs line names the same inputs.
  assert.match(md, new RegExp(`peak ${EXAMPLE.peakTxPerHour} tx/h for ${EXAMPLE.peakHours} h`));
  assert.match(md, new RegExp(`${params.inflightProxy.p90S} s in flight`));
});

test('sizing.md and llms.txt carry the current parameters and their date', () => {
  assert.match(md, new RegExp(`mainnet block ${params.height.toLocaleString('en-US')}`));
  assert.match(md, /0\.7142688 DUST\/day/);
  assert.match(md, /\| DUST capacity per NIGHT \(cap\) \| 5 DUST \|/);
  for (const p of presets.presets) assert.ok(md.includes(`| ${p.label} |`), p.label);
  const llms = llmsTxt(params);
  for (const path of ['/sizing.md', '/params.json', '/presets.json']) assert.ok(llms.includes(`https://night-fee-estimator.vercel.app${path}`), path);
  assert.match(llms, new RegExp(`mainnet block ${params.height.toLocaleString('en-US')}`));
});

test('sizing.md stays generic', () => {
  assert.doesNotMatch(md + llmsTxt(params), /payroll|payday|employee|salar/i);
});
