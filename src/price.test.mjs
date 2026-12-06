import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchNightUsd, COINGECKO_URL, COINGECKO_ID, EXAMPLE_NIGHT_USD } from './price.js';

const fixedNow = () => new Date('2026-12-06T09:30:00Z');
const respond = (status, body) => async (url, opts) => {
  respond.lastUrl = url; respond.lastOpts = opts;
  return { ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'function' ? body() : body) };
};

test('the coin ID is pinned to midnight-3, never searched by name', () => {
  assert.equal(COINGECKO_ID, 'midnight-3');
  assert.equal(COINGECKO_URL, 'https://api.coingecko.com/api/v3/simple/price?ids=midnight-3&vs_currencies=usd');
  assert.doesNotMatch(COINGECKO_URL, /search|ids=midnight(&|$)/);
  assert.ok(EXAMPLE_NIGHT_USD.usd > 0 && /^\d{4}-\d{2}-\d{2}$/.test(EXAMPLE_NIGHT_USD.date));
});

test('fetch: success fills the price and time', async () => {
  const r = await fetchNightUsd({ fetchImpl: respond(200, { 'midnight-3': { usd: 0.04298 } }), now: fixedNow });
  assert.deepEqual(r, { ok: true, usd: 0.04298, at: '2026-12-06T09:30:00.000Z' });
  assert.equal(respond.lastUrl, COINGECKO_URL);
  assert.equal(respond.lastOpts.headers.accept, 'application/json');
  assert.equal(respond.lastOpts.headers['x-cg-demo-api-key'], undefined, 'no API key');
});

test('fetch: failures come back as ok:false and never throw', async () => {
  const cases = {
    'rate limited': respond(429, {}),
    'server error': respond(503, {}),
    'zero price': respond(200, { 'midnight-3': { usd: 0 } }),
    'negative price': respond(200, { 'midnight-3': { usd: -1 } }),
    'string price': respond(200, { 'midnight-3': { usd: '0.04' } }),
    'wrong coin (unrelated "midnight" ERC-20)': respond(200, { midnight: { usd: 0.5 } }),
    'empty object': respond(200, {}),
    'not JSON': respond(200, () => { throw new SyntaxError('bad json'); }),
    'network / CORS error': async () => { throw new TypeError('Failed to fetch'); },
  };
  for (const [name, impl] of Object.entries(cases)) {
    const r = await fetchNightUsd({ fetchImpl: impl, now: fixedNow });
    assert.equal(r.ok, false, name);
    assert.equal(typeof r.reason, 'string', name);
  }
});

test('fetch: a hung request times out instead of spinning forever', async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const r = await fetchNightUsd({ fetchImpl: hang, timeoutMs: 20 });
  assert.deepEqual(r, { ok: false, reason: 'timed out' });
});
