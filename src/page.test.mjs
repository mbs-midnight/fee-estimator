// The page and the API agree: render the page (the same server bundle the build
// pre-renders with) from the same initial inputs main.jsx derives from a URL,
// and compare it with /api/estimate's response for that URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { pageInitial } from './estimate.js';
import { respond } from '../api/estimate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
// Inside node_modules so the bundle resolves react and react-dom, as postbuild's does.
const out = mkdtempSync(join(root, 'node_modules', '.ssr-test-'));
let render;

before(async () => {
  await build({ root, logLevel: 'silent', build: { ssr: 'src/entry-server.jsx', outDir: out, emptyOutDir: true } });
  ({ render } = await import(pathToFileURL(join(out, 'entry-server.js')).href));
});
after(() => rmSync(out, { recursive: true, force: true }));

const decode = (s) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
// What the page shows for a URL search string.
function page(search) {
  const html = render(pageInitial(search, { params, presets }));
  const night = /data-night="([^"]+)"/.exec(html)[1];
  const peakPanel = html.slice(html.indexOf('Peak load'));
  const peakField = /<input type="number"[^>]*\svalue="([^"]*)"/.exec(peakPanel)[1]; // the first field: peak tx per hour
  const note = /<p class="line peak-note"[^>]*>([^<]*)<\/p>/.exec(html);
  return { night: Number(night), peakTxPerHour: Number(peakField), note: note ? decode(note[1]) : null };
}

test('page = API for tx=call_light:200 with no peak given: same NIGHT, same scaled peak, same note', () => {
  const p = page('?tx=call_light:200');
  const { status, body } = respond('/api/estimate?tx=call_light:200');
  assert.equal(status, 200);
  assert.equal(p.night, body.recommendedNight);
  assert.equal(p.peakTxPerHour, body.inputs.peakTxPerHour);
  assert.ok(body.notes.length === 1 && p.note === body.notes[0], `page note: ${p.note}`);
});

test('a link with inconsistent inputs opens with the error and greyed results, like the API\'s 422', () => {
  const search = '?tx=call_light:150&peakTxPerHour=300';
  assert.equal(respond(`/api/estimate${search}`).status, 422);
  const html = render(pageInitial(search, { params, presets }));
  assert.match(html, /class="sticky stale"/);
  assert.match(html, /class="field-error" role="alert">Your peaks add up to more transactions than your daily total\./);
});

test('page = API when the peak is given, when it fits, and with no inputs (the API given the page\'s default mix)', () => {
  for (const search of ['?tx=call_light:200&peakTxPerHour=20', '?tx=call_light:2000', '?tx=call_light:200&peakHours=1&peakCountPerDay=1/7', '?tx=call_light:200&peakPerHour=20&peaksPerDay=1/7&utxosPerWallet=4', '']) {
    const { body } = respond(`/api/estimate${search || '?tx=call_typical:1000&tx=transfer_guaranteed:200'}`);
    const p = page(search);
    assert.equal(p.night, body.recommendedNight, search);
    assert.equal(p.peakTxPerHour, body.inputs.peakTxPerHour, search);
    assert.equal(p.note, body.notes[0] ?? null, search);
  }
});

test('"verified on mainnet" shows only for a report that meets the rule: ≥3 addresses, each ≥6 h, all matching 0.7143', () => {
  const check = JSON.parse(readFileSync(join(root, 'data', 'dust_generation_check.json'), 'utf8'));
  const ok = check.addresses.filter((a) => a.status === 'matches' && a.spanHours >= 6 && !a.dropped.length && +a.observedDustPerNightPerDay.toFixed(4) === 0.7143);
  assert.equal(check.verdict, 'matches');
  assert.ok(ok.length >= 3, `${ok.length} addresses qualify`);
  assert.equal(check.parameter.generationDecayRate, params.dust.generationDecayRate, 'verified against today\'s parameter');
  assert.match(render(null).replace(/<!-- -->/g, ''), /Verified on mainnet \d+ \w+ \d{4}\./);
});

test('the footer links the machine-readable files, the OpenAPI description and the MCP server included', () => {
  const html = render(pageInitial('', { params, presets }));
  const footer = html.split('<footer')[1];
  for (const href of ['/sizing.md', '/llms.txt', '/openapi.json', 'https://github.com/mbs-midnight/fee-estimator/tree/main/packages/mcp-stdio#readme', '/params.json', '/presets.json', '/api/estimate?tx=call_typical:1000&amp;tx=transfer_guaranteed:200']) assert.ok(footer.includes(`href="${href}"`), href);
});
