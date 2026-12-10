// What a complete answer needs, carried by the tool's own output: nextSteps in
// every response (API and estimate_night alike), a "what this type is" line for
// every preset wherever the types are listed, and the tool description's rule for
// users who don't know their type. The refresh keeping the line's bytes in step
// with a re-pinned source is tested in scripts/refresh/lib.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { respond } from '../api/estimate.js';
import { estimateNightTool } from './mcp.js';
import { openapiSpec } from './openapi.js';
import { sizingMarkdown, UNKNOWN_TYPE } from './sizing.js';
import { approxBytes, presetWhat } from './copy.js';
import { CARDANO_WAIT_HOURS, DOCS_CNIGHT, SPLIT_TOOL, rampHours } from './estimate.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const ids = presets.presets.map((p) => p.id);
const tool = estimateNightTool(params, presets);
const SENTENCE = "If the user doesn't know their transaction's type, price the closest presets and say which fits by bytes of state written; don't assume the heaviest.";

// Every status, one call per type, several wallets, one UTXO, no burn, and a seeded sweep.
const QUERIES = [
  'tx=call_typical:1000&tx=transfer_guaranteed:200',
  'tx=call_light:300&tx=shielded_transfer_2:200&peakTxPerHour=600&peakHours=3&peakCountPerDay=1/14&peakDayTx=5000',
  'tx=call_heavy_state:5000&peakTxPerHour=2000&peakHours=2&utxoCountPerWallet=4',
  'tx=call_light:500&utxoCountPerWallet=1',
  'tx=call_light:0',
  'tx=call_light:150&peakTxPerHour=300', // 422
  'tx=nope:5', 'bufferPct=-1', '', // 400
  ...ids.map((id) => `tx=${id}:100`),
];
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rnd() * a.length)];
for (let i = 0; i < 40; i++) {
  const q = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => `tx=${pick(ids)}:${pick([1, 20, 150, 1000, 7500])}`);
  if (rnd() < 0.5) q.push(`peakTxPerHour=${pick([10, 100, 400, 2500])}`);
  if (rnd() < 0.3) q.push(`utxoCountPerWallet=${pick([1, 4, 50])}`);
  if (rnd() < 0.3) q.push(`priceMultiple=${pick([1, 2, 5])}`);
  QUERIES.push(q.join('&'));
}
const responses = QUERIES.map((q) => ({ q, ...respond(`/api/estimate?${q}`) }));
const fmt = (n, d = 2) => n.toLocaleString('en-US', { maximumFractionDigits: d });

test('every response carries nextSteps: plain sentences, each with a link', () => {
  assert.deepEqual([...new Set(responses.map((r) => r.status))].sort(), [200, 400, 422]);
  for (const { q, body } of responses) {
    assert.ok(Array.isArray(body.nextSteps) && body.nextSteps.length > 0, q);
    for (const s of body.nextSteps) {
      assert.equal(typeof s, 'string', q);
      assert.ok(!s.includes('\n'), `${q}: one line`);
      assert.match(s, /https:\/\/\S+/, `${q}: a link in "${s}"`);
    }
  }
});

test('nextSteps for an estimate: register once, wait, split, wait, ramp, headroom, with the answer\'s numbers', () => {
  const funded = responses.filter((r) => r.status === 200 && r.body.recommendedNight > 0);
  assert.ok(funded.length > 40);
  for (const { q, body } of funded) {
    const s = body.nextSteps, w = body.wallets, split = w.utxoCount > 1;
    assert.equal(s.length, split ? 6 : 5, q);
    assert.match(s[0], /once in the cNIGHT-generates-DUST \(cNgD\) DApp: one registration per stake address, and never register again while you wait/, q);
    assert.ok(s[0].includes(DOCS_CNIGHT));
    assert.ok(s[1].includes(`about ${CARDANO_WAIT_HOURS} h`), q);
    if (split) {
      assert.ok(s[2].includes(`split the cNIGHT into ${fmt(w.utxoCount, 0)} equal UTXOs of about ${fmt(w.nightPerUtxo)} NIGHT`), `${q}: ${s[2]}`);
      assert.match(s[2], /registration merged it into one UTXO/);
      assert.ok(s[2].includes(SPLIT_TOOL));
      assert.ok(s[3].includes(`about ${CARDANO_WAIT_HOURS} h more`), q);
    } else assert.match(s[2], /No split is needed/, q);
    const ramp = s.at(-2), { hours } = rampHours(body);
    assert.ok(ramp.includes(`about ${fmt(Math.ceil(hours), 0)} h`), `${q}: ${ramp}`);
    assert.ok(ramp.includes(`about ${fmt(Math.ceil(hours + CARDANO_WAIT_HOURS * (split ? 2 : 1)), 0)} h`), `${q}: hours after registering`);
    assert.ok(ramp.includes(body.pageUrl), q);
    assert.match(ramp, body.sizedBy === 'daily burn' ? /share of the worst stretch/ : /every UTXO is full/, q);
    const spike = s.at(-1);
    assert.match(spike, /^Keep headroom for fee spikes/, q);
    assert.ok(spike.includes(`instead of ${fmt(body.recommendedNight)}`), q);
    const doubled = respond(`/api/estimate?${q}&priceMultiple=${body.inputs.priceMultiple * 2}`.replace(/&priceMultiple=[\d.]+(?=&priceMultiple)/, ''));
    assert.ok(spike.includes(`about ${fmt(doubled.body.recommendedNight)} NIGHT`), `${q}: ${spike}`);
  }
});

test('every preset has its "what this type is" line: bytes written, and an example except for deploys', () => {
  for (const p of presets.presets) {
    assert.equal(p.what, presetWhat(p.id, p.source.bytesWritten), p.id);
    assert.ok(p.what.includes(`${approxBytes(p.source.bytesWritten)} of`), `${p.id}: "${p.what}" vs ${p.source.bytesWritten} B written`);
    if (p.id.startsWith('deploy')) {
      // Deploys differ only in initial state: read, compute and churn are the same for every deploy.
      assert.equal(p.what, `a deployment writing ${approxBytes(p.source.bytesWritten)} of initial state`, p.id);
      assert.doesNotMatch(p.what, /circuit/, p.id);
    } else assert.match(p.what, /, e\.g\. \S/, p.id);
  }
  assert.equal(presets.presets.find((p) => p.id === 'call_heavy_state').what, 'a call writing ~7.4 KB of state, e.g. an NFT mint with metadata');
  assert.match(presets.presets.find((p) => p.id === 'transfer_guaranteed').what, /guaranteed segment/);
  assert.match(presets.presets.find((p) => p.id === 'shielded_transfer_2').what, /fallible offer/);
});

test('the line is in the tool\'s tx description, openapi.json, sizing.md and every feePerTransaction', () => {
  const txParam = openapiSpec(params, presets).paths['/api/estimate'].get.parameters.find((p) => p.name === 'tx');
  const md = sizingMarkdown(params, presets);
  for (const p of presets.presets) {
    assert.ok(tool.inputSchema.properties.tx.description.includes(`\`${p.id}\` (${p.what})`), `tool: ${p.id}`);
    assert.ok(txParam.description.includes(`\`${p.id}\` (${p.what})`), `openapi: ${p.id}`);
    assert.ok(md.includes(`\`${p.id}\` (${p.what})`), `sizing.md guide: ${p.id}`);
    assert.ok(md.includes(`| ${p.label} | ${p.what} |`), `sizing.md fee table: ${p.id}`);
  }
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  for (const { q, status, body } of responses) if (status === 200) for (const f of body.feePerTransaction) assert.equal(f.what, by[f.presetId].what, q);
});

test('the tool description says what to do when the user doesn\'t know the type', () => {
  assert.equal(UNKNOWN_TYPE, SENTENCE);
  assert.ok(tool.description.includes(SENTENCE));
  assert.ok(sizingMarkdown(params, presets).includes(SENTENCE));
});
