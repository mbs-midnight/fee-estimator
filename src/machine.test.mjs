// The files the build deploys (/sizing.md, /llms.txt), written by the same code
// postbuild.mjs runs, into a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMachineFiles, GUIDE_HEADING } from '../scripts/build/machine.mjs';
import { apiParameters, defaults, NUMERIC, scaledPeak } from './estimate.js';
import { respond } from '../api/estimate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
const out = mkdtempSync(join(tmpdir(), 'night-estimator-build-'));
writeMachineFiles(root, out);
const md = readFileSync(join(out, 'sizing.md'), 'utf8');
const llms = readFileSync(join(out, 'llms.txt'), 'utf8');
rmSync(out, { recursive: true, force: true });
const guide = md.split(GUIDE_HEADING)[1].split('\n## ')[0];

test('built sizing.md starts with the guide for AI assistants', () => {
  const lines = md.split('\n').filter((l) => l.trim());
  assert.match(lines[0], /^# /, 'title first');
  assert.equal(lines[1], GUIDE_HEADING, 'then the guide, before anything else');
  // The questions, in order.
  const order = ['pay its users\' fees', 'Which transaction types', 'busiest hour', 'stay high for the rest of the day'];
  const at = order.map((q) => guide.indexOf(q));
  assert.ok(at.every((i) => i >= 0), `all questions present: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in order');
  for (const k of ['NIGHT to hold', 'Dollars', 'Wallets × NIGHT UTXOs', 'Registration', '12 hours', 'Splitting cNIGHT', 'Fee-spike headroom', 'Parameters can change']) {
    assert.ok(guide.includes(k), `answer must include: ${k}`);
  }
});

test('built sizing.md lists every API parameter with its default, matching the parser', () => {
  const documented = apiParameters(params, presets).map((p) => p.name);
  assert.deepEqual([...documented].sort(), ['regime', 'tx', ...NUMERIC].sort(), 'docs and parser read the same parameters');
  for (const p of apiParameters(params, presets)) {
    const row = guide.split('\n').find((l) => l.startsWith(`| \`${p.name}\` |`));
    assert.ok(row, `${p.name} has a row`);
    assert.ok(row.endsWith(`| ${p.default} |`), `${p.name} shows its default: ${row}`);
  }
  const d = defaults(params);
  assert.ok(guide.includes(`| 300, scaled down`) && d.peakTxPerHour === 300);
  // The example call works.
  const url = /Example \(worked example 2 below\): (\S+)/.exec(guide)[1];
  assert.equal(respond(url).status, 200);
});

test('built llms.txt carries the API with every parameter, and points to sizing.md', () => {
  assert.match(llms, /https:\/\/night-fee-estimator\.vercel\.app\/api\/estimate\?tx=/);
  for (const p of apiParameters(params, presets)) assert.ok(llms.includes(p.required ? `${p.name} (required, no default)` : `${p.name} (default`), p.name);
  assert.match(llms, /## For AI assistants[\s\S]*sizing\.md/);
});

test('small daily volume with no peak given: the default peak is scaled to fit, and says so', () => {
  const d = defaults(params);
  const r = respond('/api/estimate?tx=call_light:200');
  assert.equal(r.status, 200);
  const expected = scaledPeak(200, d.peakHours, d.peakCountPerDay);
  assert.equal(r.body.inputs.peakTxPerHour, expected);
  assert.equal(r.body.notes.length, 1);
  assert.match(r.body.notes[0], /third of the day's transactions/);
  assert.ok(r.body.pageUrl.includes(`peakTxPerHour=${expected}`), 'the page link carries the value used');
  assert.ok(guide.includes(`200 tx/day → ${expected}/h`), 'the doc shows the same number');
  // Reopening that link gives the same answer, with no note (the peak is now given).
  const again = respond(`/api/estimate${new URL(r.body.pageUrl).search}`);
  assert.equal(again.body.recommendedNight, r.body.recommendedNight);
  assert.equal(again.body.notes.length, 0);
  // Large enough volumes keep the page default; a given peak is never changed.
  assert.equal(respond('/api/estimate?tx=call_light:600').body.inputs.peakTxPerHour, d.peakTxPerHour);
  const given = respond('/api/estimate?tx=call_light:200&peakTxPerHour=300');
  assert.equal(given.status, 422);
  assert.equal(given.body.error.code, 'peaksExceedDaily');
});
