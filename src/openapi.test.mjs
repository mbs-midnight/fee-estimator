// /openapi.json: a valid OpenAPI 3.1 document whose parameters are exactly what
// the API reads and whose schemas describe exactly what it returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Validator } from '@seriousme/openapi-schema-validator';
import Ajv2020 from 'ajv/dist/2020.js';
import { openapiSpec } from './openapi.js';
import { parseQuery, answer, apiParameters, ALIASES } from './estimate.js';
import { readyMadeCalls, sizingMarkdown, llmsTxt } from './sizing.js';
import { writeMachineFiles } from '../scripts/build/machine.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
const ctx = { params, presets };
const spec = openapiSpec(params, presets);
const op = spec.paths['/api/estimate'].get;
const call = (search) => answer(new URLSearchParams(search), ctx);

// Every leaf path of a value, arrays as `[]` (as in sizing.md's field table).
function leaves(v, path = '') {
  if (Array.isArray(v)) return v.flatMap((x) => (x !== null && typeof x === 'object' ? leaves(x, `${path}[]`) : [`${path}[]`]));
  if (v !== null && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k));
  return [path];
}
// Every leaf path a schema allows.
function schemaLeaves(s, path = '') {
  if (s.type === 'array') return s.items.type === 'object' ? schemaLeaves(s.items, `${path}[]`) : [`${path}[]`];
  if (s.type === 'object') return Object.entries(s.properties).flatMap(([k, x]) => schemaLeaves(x, path ? `${path}.${k}` : k));
  return [path];
}

// A sweep of inputs that between them reach every field and all three statuses.
const SWEEP = [
  '', 'tx=call_light:200', 'tx=call_light:0', 'tx=call_light:1000&priceMultiple=0',
  'tx=call_light:300&tx=shielded_transfer_2:200&peakTxPerHour=600&peakHours=3&peakCountPerDay=1/14&peakDayTx=5000',
  'tx=call_heavy_state:5000&peakTxPerHour=2000&peakHours=2&utxoCountPerWallet=100000&priceMultiple=3',
  'tx=deploy:2&tx=call_event:900&regime=' + params.scenarios.map((s) => s.id).at(-1),
  'tx=call_light:150&peakTxPerHour=300', 'tx=call_light:30&peakCountPerDay=1/14&peakDayTx=5', 'tx=call_light:1000&peakCountPerDay=1/14&peakDayTx=10',
  'tx=nope:5', 'bufferPct=-1&regime=x', 'peakPerHour=40&peakTxPerHour=40',
  'tx=call_light:300&peakPerHour=40&peaksPerDay=1/7&utxosPerWallet=4',
  ...presets.presets.map((p) => `tx=${p.id}:100&inflightSeconds=5&bufferPct=10`),
];
const responses = SWEEP.map(call);

test('openapi.json is a valid OpenAPI 3.1 document', async () => {
  const v = new Validator();
  const res = await v.validate(structuredClone(spec));
  assert.equal(v.version, '3.1');
  assert.deepEqual(res.errors, undefined, JSON.stringify(res.errors, null, 1));
  assert.ok(res.valid);
});

test('its query parameters are exactly what the API reads, with type, unit, default and description', () => {
  const read = new Set();
  const recorder = { get: (k) => (read.add(k), null), getAll: (k) => (read.add(k), []) };
  parseQuery(recorder, ctx);
  assert.deepEqual(op.parameters.map((p) => p.name).sort(), [...read].sort());
  const defs = Object.fromEntries(apiParameters(params, presets).map((p) => [p.name, p]));
  for (const p of op.parameters) {
    assert.equal(p.in, 'query');
    assert.ok(p.schema.type || p.schema.anyOf, `${p.name} has a type`);
    assert.ok(p['x-unit'] && p.description.includes(`Unit: ${p['x-unit']}.`), `${p.name} has a unit`);
    if (ALIASES[p.name]) { assert.equal(p.deprecated, true); continue; }
    assert.ok(p.description.includes('Default: '), `${p.name} has a default`);
    if (defs[p.name].defaultValue != null) assert.deepEqual(p.schema.default, defs[p.name].defaultValue);
  }
});

test('the documented defaults are the API\'s: leaving a parameter out = giving its default', () => {
  for (const p of op.parameters.filter((x) => !x.deprecated && x.schema.default !== undefined && x.name !== 'peakTxPerHour')) {
    const q = new URLSearchParams('tx=call_light:5000');
    if (p.name === 'tx') { q.delete('tx'); for (const t of p.schema.default) q.append('tx', t); } else q.set(p.name, String(p.schema.default));
    const given = answer(q, ctx).body, omitted = call(p.name === 'tx' ? '' : 'tx=call_light:5000').body;
    assert.equal(given.recommendedNight, omitted.recommendedNight, p.name);
  }
});

test('the schemas describe every response field, and nothing else', () => {
  assert.deepEqual([...new Set(responses.map((r) => r.status))].sort(), [200, 400, 422]);
  const byStatus = { 200: 'Estimate', 400: 'BadRequest', 422: 'Inconsistent' };
  for (const [status, name] of Object.entries(byStatus)) {
    const schema = spec.components.schemas[name];
    const seen = new Set(responses.filter((r) => r.status === +status).flatMap((r) => leaves(r.body)));
    const documented = new Set(schemaLeaves(schema).filter((p) => p !== 'commit'));
    assert.deepEqual([...seen].sort(), [...documented].sort(), `${status}: fields returned = fields documented`);
    for (const p of schemaLeaves(schema)) {
      const leaf = p.split('.').reduce((s, k) => { const key = k.replace(/\[\]$/, ''); const x = s.properties[key]; return k.endsWith('[]') ? x.items : x; }, schema);
      assert.ok(leaf['x-unit'] && leaf.description.includes('Unit:'), `${status} ${p} has a unit`);
    }
  }
});

test('every response in the sweep, and every example, validates against its schema', () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat('uri', true).addFormat('date-time', true);
  ajv.addSchema(spec, 'openapi.json');
  const validate = Object.fromEntries(Object.entries(op.responses).map(([s, r]) => [s, ajv.getSchema(`openapi.json${r.content['application/json'].schema.$ref}`)]));
  for (const [i, r] of responses.entries()) assert.ok(validate[r.status](r.body), `${SWEEP[i]}: ${ajv.errorsText(validate[r.status].errors)}`);
  // A field the schema doesn't know is caught.
  assert.equal(validate[200]({ ...responses[0].body, extra: 1 }), false);
  for (const [s, r] of Object.entries(op.responses)) {
    for (const [id, ex] of Object.entries(r.content['application/json'].examples)) assert.ok(validate[s](ex.value), `${s} example ${id}`);
  }
});

test('one example per transaction type, plus a mix and a peak day, each the API\'s answer for its URL', () => {
  const examples = op.responses[200].content['application/json'].examples;
  assert.deepEqual(Object.keys(examples), [...presets.presets.map((p) => p.id), 'mix', 'peak-day']);
  for (const [id, ex] of Object.entries(examples)) {
    const url = new URL(ex.description.replace(/^GET /, ''));
    assert.equal(url.pathname, '/api/estimate');
    const r = answer(url.searchParams, ctx);
    assert.equal(r.status, 200, id);
    assert.deepEqual(ex.value, r.body, id);
    if (id in Object.fromEntries(presets.presets.map((p) => [p.id]))) assert.deepEqual(ex.value.inputs.tx.map((t) => t.presetId), [id]);
  }
  assert.ok(Object.keys(op.responses[400].content['application/json'].examples).length === 1);
  assert.ok(Object.keys(op.responses[422].content['application/json'].examples).length === 1);
});

test('sizing.md lists the same ready-made calls with their current answers; sizing.md, llms.txt link openapi.json', () => {
  const md = sizingMarkdown(params, presets);
  const section = md.split('### Ready-made calls')[1].split('\n## ')[0].split('\n### ')[0];
  const lines = section.split('\n').filter((l) => l.startsWith('- '));
  const calls = readyMadeCalls(params, presets);
  assert.equal(lines.length, calls.length);
  calls.forEach((c, i) => {
    const m = /: (https:\S+) → \*\*([\d,.]+) NIGHT\*\* \(sized by ([^)]+)\)$/.exec(lines[i]);
    assert.ok(m, lines[i]);
    const r = answer(new URL(m[1]).searchParams, ctx);
    assert.equal(r.status, 200);
    assert.equal(Number(m[2].replace(/,/g, '')), r.body.recommendedNight, c.id);
    assert.equal(m[3], r.body.sizedBy);
  });
  assert.ok(md.includes('https://night-fee-estimator.vercel.app/openapi.json'));
  assert.ok(llmsTxt(params, presets).includes('(https://night-fee-estimator.vercel.app/openapi.json)'));
});

test('the build writes openapi.json', () => {
  const out = mkdtempSync(join(tmpdir(), 'night-estimator-openapi-'));
  try {
    writeMachineFiles(root, out);
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'openapi.json'), 'utf8')), JSON.parse(JSON.stringify(spec)));
  } finally { rmSync(out, { recursive: true, force: true }); }
});
