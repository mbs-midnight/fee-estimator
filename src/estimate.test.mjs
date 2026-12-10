import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { budget } from './model.js';
import { defaults, parseQuery, toQuery, pageInitial } from './estimate.js';
import { sizingMarkdown, EXAMPLES, exampleInputs, apiUrl, num } from './sizing.js';
import handler, { respond } from '../api/estimate.js';

const params = JSON.parse(readFileSync(new URL('./params.json', import.meta.url), 'utf8'));
const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
const ctx = { params, presets };
const api = (inputs) => respond(`/api/estimate?${toQuery(inputs, params, { withTx: true })}`);

// budget() called directly, without estimate.js, for the same inputs.
const direct = (i) => budget({
  rows: i.tx.map((t) => ({ frac: by[t.presetId].frac, txPerDay: t.txPerDay })),
  price: params.minBlockPrice * i.priceMultiple, factors: params.scenarios.find((s) => s.id === i.regime).factors, dust: params.dust,
  bufferPct: i.bufferPct, nightUsd: 0, peakTxPerHour: i.peakTxPerHour, peakHours: i.peakHours, peaksPerDay: i.peakCountPerDay,
  peakDayTx: i.peakDayTx, inflightSeconds: i.inflightSeconds, utxosPerWallet: i.utxoCountPerWallet,
});
const r2 = (n) => +n.toFixed(2);

test('API ≡ budget() across a sweep of inputs', () => {
  const d = defaults(params);
  const mixes = [d.tx, [{ presetId: 'call_light', txPerDay: 300 }, { presetId: 'shielded_transfer_2', txPerDay: 200 }],
    [{ presetId: 'call_heavy_state', txPerDay: 50 }], [{ presetId: 'deploy_medium', txPerDay: 1 }, { presetId: 'call_event', txPerDay: 2500 }]];
  let ok = 0, invalid = 0;
  for (const tx of mixes) for (const peaksPerDay of [1 / 14, 1 / 7, 1, 3]) for (const share of [0.2, 0.8]) for (const peakHours of [1, 3])
    for (const dayFill of [null, 0.5, 1.2]) for (const bufferPct of [0, 25]) for (const priceMultiple of [1, 3]) for (const regime of ['write', 'block'])
      for (const utxosPerWallet of [1, 10]) {
        const total = tx.reduce((a, t) => a + t.txPerDay, 0), C = 24 / peaksPerDay;
        const peakPerHour = Math.min(total, total * C / 24) * share / peakHours;
        const cycle = total * Math.max(1, C / 24);
        const peakDayTx = dayFill == null ? null : peakPerHour * peakHours + (cycle - peakPerHour * peakHours) * dayFill; // 1.2: deliberately too many
        const i = { ...d, tx, peakTxPerHour: peakPerHour, peakHours, peakCountPerDay: peaksPerDay, peakDayTx, bufferPct, priceMultiple, regime, utxoCountPerWallet: utxosPerWallet };
        const { status, body } = api(i);
        const b = direct(i);
        const tag = JSON.stringify({ tx: tx.map((t) => t.presetId), peaksPerDay, share, peakHours, dayFill, bufferPct, priceMultiple, regime, utxosPerWallet });
        if (!b.valid) {
          assert.equal(status, 422, tag); assert.equal(body.error.code, b.error.code, tag); invalid++;
          continue;
        }
        assert.equal(status, 200, tag);
        assert.equal(body.recommendedNight, r2(b.nightRecommended), tag);
        assert.equal(body.sizedBy, b.sizedBy, tag);
        assert.equal(body.dailyDustBurn, +b.dailyBurn.toFixed(4), tag);
        assert.equal(body.constraints.nightLargestConstraint, r2(b.nightUnbuffered), tag);
        assert.equal(body.wallets.walletCount, b.walletsNeeded, tag);
        assert.equal(body.wallets.utxoCount, b.totalUtxos, tag);
        assert.equal(body.wallets.txInFlightAtPeak, b.concurrent, tag);
        assert.deepEqual(body.feePerTransaction.map((f) => f.feeDust), b.priced.map((p) => +p.fee.toFixed(6)), tag);
        assert.equal(body.warnings.some((w) => w.code === 'utxoTooSmall'), b.utxoTooSmall, tag);
        // The page link carries the same inputs: parsing it back gives the same answer.
        const back = parseQuery(new URL(body.pageUrl).searchParams, ctx);
        assert.deepEqual(back.errors, [], tag);
        assert.equal(r2(direct(back.inputs).nightRecommended), body.recommendedNight, tag);
        ok++;
      }
  assert.ok(ok > 1000 && invalid > 50, `ok ${ok}, invalid ${invalid}`);
});

test('API: no tx is refused with a 400 that says to ask for the types and daily counts', () => {
  for (const url of ['/api/estimate', '/api/estimate?peakTxPerHour=300&bufferPct=10']) {
    const { status, body } = respond(url);
    assert.equal(status, 400, url);
    assert.equal(body.ok, false);
    assert.match(body.errors[0], /^tx is required: ask the user which transaction types their app sends and how many of each per day/);
    for (const p of presets.presets) assert.ok(body.errors[0].includes(p.id), p.id);
  }
  // The page alone keeps its default mix.
  assert.deepEqual(pageInitial('?bufferPct=10', ctx).tx, defaults(params).tx);
});

test('API: other defaults are the page defaults; inputs, parameters and version are echoed', () => {
  const { status, body } = respond('/api/estimate?tx=call_typical:1000&tx=transfer_guaranteed:200');
  assert.equal(status, 200);
  const d = defaults(params);
  assert.deepEqual(body.inputs.tx.map(({ presetId, txPerDay }) => ({ presetId, txPerDay })), d.tx);
  assert.equal(body.inputs.peakTxPerHour, 300);
  assert.equal(body.inputs.inflightSeconds, params.inflightProxy.p90S);
  assert.equal(body.recommendedNight, r2(direct(d).nightRecommended));
  assert.equal(body.parameters.asOfBlock, params.height);
  assert.equal(body.parameters.asOfDate, params.timestamp);
  assert.match(body.modelVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(body.pageUrl, 'https://night-fee-estimator.vercel.app/');
});

test('API: unreadable inputs are a 400 with every problem listed', () => {
  const { status, body } = respond('/api/estimate?tx=nope:5&tx=call_light:-1&bufferPct=lots&regime=nowhere&utxoCountPerWallet=0');
  assert.equal(status, 400);
  assert.equal(body.errors.length, 5);
});

test('URL inputs round-trip: parseQuery(toQuery(x)) = x, fractions included', () => {
  const i = { ...defaults(params), tx: [{ presetId: 'call_light', txPerDay: 300 }], peakCountPerDay: 1 / 14, peakDayTx: 5000, bufferPct: 10 };
  const q = toQuery(i, params);
  assert.match(q, /peakCountPerDay=1\/14/);
  assert.match(q, /tx=call_light:300/);
  const back = parseQuery(new URLSearchParams(q), ctx);
  assert.deepEqual(back.errors, []);
  assert.deepEqual({ ...back.inputs, peakCountPerDay: +back.inputs.peakCountPerDay.toFixed(12) }, { ...i, peakCountPerDay: +i.peakCountPerDay.toFixed(12) });
  assert.equal(toQuery(defaults(params), params), '', 'defaults give a bare URL');
});

test("sizing.md's examples equal the API's responses", () => {
  const md = sizingMarkdown(params, presets);
  for (const ex of EXAMPLES) {
    const url = apiUrl(params, exampleInputs(params, ex));
    assert.ok(md.includes(`API: ${url}`), `${ex.title} lists its API call`);
    const { status, body } = respond(url);
    assert.equal(status, 200);
    const sec = md.split(`### ${ex.title}`)[1].split('\n### ')[0];
    const row = (k) => sec.split('\n').find((l) => l.startsWith(`| ${k} |`) || l.startsWith(`| **${k}** |`)).split('|')[2].trim().replace(/\*\*/g, '');
    assert.equal(row('Recommended holding'), num(body.recommendedNight, 2));
    assert.equal(row('Largest of 1–4'), num(body.constraints.nightLargestConstraint, 2));
    assert.equal(row('Daily burn'), num(body.dailyDustBurn, 2));
    assert.equal(row('Wallets'), num(body.wallets.walletCount, 0));
    assert.equal(row('NIGHT per UTXO'), num(body.wallets.nightPerUtxo, 2));
    assert.match(sec, new RegExp(`sized by: ${body.sizedBy}\\)`));
  }
  // The example call in the AI section is a working request.
  const first = /Example \(worked example 2 below\): (\S+)/.exec(md)[1];
  assert.equal(respond(first).status, 200);
});

test('API handler: CORS open, 5-minute cache, JSON; OPTIONS and other methods', () => {
  const call = (method, url) => {
    const res = { headers: {}, statusCode: 200, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b = '') { this.body = b; } };
    handler({ method, url }, res);
    return res;
  };
  const g = call('GET', '/api/estimate?tx=call_light:100&peakTxPerHour=10');
  assert.equal(g.statusCode, 200);
  assert.equal(g.headers['access-control-allow-origin'], '*');
  assert.equal(g.headers['cache-control'], 'public, max-age=300, s-maxage=300');
  assert.match(g.headers['content-type'], /application\/json/);
  assert.equal(JSON.parse(g.body).ok, true);
  assert.equal(call('OPTIONS', '/api/estimate').statusCode, 204);
  assert.equal(call('POST', '/api/estimate').statusCode, 405);
});
