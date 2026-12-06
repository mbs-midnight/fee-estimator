// price.js -- NIGHT/USD, used only for the dollar figures. The headline NIGHT
// number never depends on it.
//
// Default: a dated example price (below). Live: only when the user asks
// ("Use live price"), fetched straight from the browser with no API key.
// CoinGecko's simple/price allows that: it answers with
// access-control-allow-origin: * (checked 2026-12-06, GET and preflight).
//
// The coin ID is pinned. Never search by name: CoinGecko's "midnight" is an
// unrelated Polygon token that also uses the symbol NIGHT; "midnight-3" is
// Midnight's NIGHT (Cardano native asset).

export const COINGECKO_ID = 'midnight-3';
export const COINGECKO_URL = `https://api.coingecko.com/api/v3/simple/price?ids=${COINGECKO_ID}&vs_currencies=usd`;

// CoinGecko simple/price for midnight-3, 2026-12-06 05:52 UTC.
export const EXAMPLE_NIGHT_USD = { usd: 0.04298, date: '2026-12-06', source: 'CoinGecko (midnight-3)' };

// Fetch the live price. Resolves to { ok: true, usd, at } or
// { ok: false, reason } and never throws: network errors, CORS, rate limits
// (429), timeouts and malformed data all come back as ok: false.
export async function fetchNightUsd({ fetchImpl = globalThis.fetch, timeoutMs = 8000, now = () => new Date() } = {}) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(COINGECKO_URL, { signal: ctl?.signal, headers: { accept: 'application/json' } });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    let j;
    try { j = await r.json(); } catch { return { ok: false, reason: 'not JSON' }; }
    const usd = j?.[COINGECKO_ID]?.usd;
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return { ok: false, reason: 'no valid price in the response' };
    return { ok: true, usd, at: now().toISOString() };
  } catch (e) {
    return { ok: false, reason: e?.name === 'AbortError' ? 'timed out' : 'network error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
