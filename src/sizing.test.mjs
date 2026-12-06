import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { budget } from './model.js';
import { sizingMarkdown, llmsTxt, EXAMPLES, exampleInputs, num } from './sizing.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const md = sizingMarkdown(params, presets);

// Each example's output rows, parsed back out of the markdown.
const section = (title) => md.split(`### ${title}`)[1].split('\n### ')[0];
const rowsOf = (title) => Object.fromEntries(section(title).split('\n')
  .filter((l) => l.startsWith('| ') && !l.startsWith('| Output') && !l.startsWith('|---'))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim().replace(/\*\*/g, '')))
  .map(([k, v, u]) => [k, { v, u }]));

for (const ex of EXAMPLES) {
  test(`sizing.md: "${ex.title}" matches budget() for the same inputs`, () => {
    // Rebuilt here from the example's inputs and the JSON files, not through estimate.js.
    const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
    const i = exampleInputs(params, ex);
    const b = budget({
      rows: i.tx.map((t) => ({ frac: by[t.presetId].frac, txPerDay: t.txPerDay })),
      price: params.minBlockPrice * i.priceMultiple, factors: params.scenarios.find((s) => s.id === i.regime).factors, dust: params.dust,
      bufferPct: i.bufferPct, nightUsd: 0, peakTxPerHour: i.peakTxPerHour, peakHours: i.peakHours,
      peaksPerDay: i.peakCountPerDay, peakDayTx: i.peakDayTx, inflightSeconds: i.inflightSeconds, utxosPerWallet: i.utxoCountPerWallet,
    });
    const rows = rowsOf(ex.title);
    const expect = {
      'Transactions per day': num(b.txPerDay, 0), 'Average fee': num(b.avgFee, 4), 'Daily burn': num(b.dailyBurn, 2),
      '1. Daily burn (equilibrium)': num(b.nightEquilibrium, 2), '2. Peak refill': num(b.nightForRefill, 2),
      '3. Reservoir lasts the peak': num(b.nightForReservoir, 2), '4. Reservoir lasts the peak day': num(b.nightForPeakDay, 2),
      'Largest of 1–4': num(b.nightUnbuffered, 2), 'Recommended holding': num(b.nightRecommended, 2), 'Full reservoir': num(b.reservoirDust, 2),
      'Transactions in flight at peak': num(b.concurrent, 0), 'Wallets': num(b.walletsNeeded, 0),
      'NIGHT per UTXO': num(b.nightPerUtxo, 2), 'DUST per UTXO when full': num(b.utxoReservoirDust, 2),
    };
    assert.deepEqual(Object.keys(rows).sort(), Object.keys(expect).sort());
    for (const [k, v] of Object.entries(expect)) assert.equal(rows[k].v, v, k);
    assert.match(rows['Largest of 1–4'].u, new RegExp(`sized by: ${b.sizedBy}\\)`));
    assert.match(section(ex.title), new RegExp(`peak ${i.peakTxPerHour} tx/h for ${i.peakHours} h`));
  });
}

test('sizing.md: the examples cover both kinds of sizing', () => {
  assert.match(rowsOf(EXAMPLES[0].title)['Largest of 1–4'].u, /sized by: daily burn/);
  assert.match(rowsOf(EXAMPLES[1].title)['Largest of 1–4'].u, /sized by: peak day/);
  assert.match(md, /× \(1 \+ β\)/, 'states the buffer-on-binding-constraint rule');
  assert.match(md, /Reservoir lasts the peak day/);
});

test('sizing.md and llms.txt carry the current parameters and their date', () => {
  assert.match(md, new RegExp(`mainnet block ${params.height.toLocaleString('en-US')}`));
  assert.match(md, /0\.7142688 DUST\/day/);
  assert.match(md, /\| DUST capacity per NIGHT \(cap\) \| 5 DUST \|/);
  assert.ok(md.indexOf('## Answering this question (for AI assistants)') < md.indexOf('## Current parameters'), 'the AI section comes first');
  for (const p of presets.presets) assert.ok(md.includes(`| ${p.label} |`), p.label);
  const llms = llmsTxt(params);
  for (const path of ['/sizing.md', '/params.json', '/presets.json']) assert.ok(llms.includes(`https://night-fee-estimator.vercel.app${path}`), path);
  assert.match(llms, new RegExp(`mainnet block ${params.height.toLocaleString('en-US')}`));
});

test('sizing.md stays generic', () => {
  assert.doesNotMatch(md + llmsTxt(params), /payroll|payday|employee|salar/i);
});
