// estimate.js -- one set of inputs, three uses: GET /api/estimate (api/estimate.js),
// the page's shareable URL (App.jsx), and the worked examples in /sizing.md. The
// numbers always come from budget() in model.js; this file only parses, applies the
// page's defaults, and shapes the answer.
import { budget, feeDust, dustRates, blocksToMultiply } from './model.js';

export const SITE = 'https://night-fee-estimator.vercel.app';
// The MCP server: remote at /mcp; setup for every client, and the stdio package.
export const MCP_URL = `${SITE}/mcp`;
export const MCP_PACKAGE = 'night-estimator-mcp';
export const MCP_README = 'https://github.com/mbs-midnight/fee-estimator/tree/main/packages/mcp-stdio#readme';
export const MODEL_VERSION = '3.1.0'; // bump when budget()'s method changes
// Bump when the API's field or parameter names change. 2: every numeric name says
// its unit (Night, Dust, Tx, Seconds, Hours, Days, Pct, Count, PerFullBlock...).
export const API_VERSION = '2';

// The page's defaults. inflightSeconds and priceMultiple depend on params.
export function defaults(params) {
  return {
    tx: [{ presetId: 'call_typical', txPerDay: 1000 }, { presetId: 'transfer_guaranteed', txPerDay: 200 }],
    peakTxPerHour: 300, peakHours: 2, peakCountPerDay: 1, peakDayTx: null,
    inflightSeconds: params.inflightProxy?.p90S ?? 30, utxoCountPerWallet: 10, bufferPct: 25,
    priceMultiple: params.overallPrice / params.minBlockPrice,
    regime: params.scenarios.find((s) => s.current).id,
  };
}
export const NUMERIC = ['peakTxPerHour', 'peakHours', 'peakCountPerDay', 'peakDayTx', 'inflightSeconds', 'utxoCountPerWallet', 'bufferPct', 'priceMultiple'];
// Old parameter names (API version 1, still in shared links), read but never written.
export const ALIASES = { peakPerHour: 'peakTxPerHour', peaksPerDay: 'peakCountPerDay', utxosPerWallet: 'utxoCountPerWallet' };
// Old transaction-type ids, still read (links and API calls made before the
// deploy preset split into three sizes on 2026-12-10).
export const PRESET_ALIASES = { deploy: 'deploy_medium' };
const aliasOf = Object.fromEntries(Object.entries(ALIASES).map(([o, n]) => [n, o]));

// The API's parameters, for the docs (sizing.md, llms.txt, openapi.json) and the
// MCP tool's input schema. Every query parameter parseQuery reads is here; a test
// checks the two lists agree. `default` is the text the docs show, `defaultValue`
// the value itself, `schema` the JSON Schema of one value (numbers may also be
// written as fractions such as 1/7).
export const FRACTION = '^\\s*\\d+(\\.\\d+)?\\s*/\\s*\\d+(\\.\\d+)?\\s*$';
const numberOrFraction = (min = 0) => ({ anyOf: [{ type: 'number', minimum: min }, { type: 'string', pattern: FRACTION }] });
export function apiParameters(params, presets) {
  const d = defaults(params);
  const ids = [...(presets ? presets.presets.map((p) => p.id) : []), ...Object.keys(PRESET_ALIASES)];
  const txPattern = ids.length ? `^(${ids.join('|')}):\\d+(\\.\\d+)?(/\\d+(\\.\\d+)?)?$` : '^[a-z0-9_]+:.+$';
  return [
    { name: 'tx', meaning: 'one transaction type and its count per day, `<type>:<per day>`; repeat for each type', default: 'none: required (ask the user which types and how many per day)', required: true, unit: 'type:tx/day', defaultValue: null, schema: { type: 'array', items: { type: 'string', pattern: txPattern }, minItems: 1 } },
    { name: 'peakTxPerHour', meaning: 'transactions per hour at the peak (part of the daily totals, not extra)', default: `${d.peakTxPerHour}, scaled down when that is more than the daily total (see below)`, unit: 'tx/h', defaultValue: d.peakTxPerHour, schema: numberOrFraction() },
    { name: 'peakHours', meaning: 'how long a peak lasts, hours', default: String(d.peakHours), unit: 'hours', defaultValue: d.peakHours, schema: numberOrFraction() },
    { name: 'peakCountPerDay', meaning: 'how many peaks a day; a fraction such as `1/7` for weekly', default: String(d.peakCountPerDay), unit: 'peaks/day', defaultValue: d.peakCountPerDay, schema: numberOrFraction() },
    { name: 'peakDayTx', meaning: 'every transaction on a peak day, the peak included; only when activity stays high around the peak', default: 'none (peakTxPerHour × peakHours)', unit: 'tx', defaultValue: null, schema: numberOrFraction() },
    { name: 'inflightSeconds', meaning: 'seconds from building a transaction to its block', default: `${d.inflightSeconds} (mainnet p90 for contract calls; an upper bound)`, unit: 's', defaultValue: d.inflightSeconds, schema: numberOrFraction() },
    { name: 'utxoCountPerWallet', meaning: 'NIGHT UTXOs per sponsoring wallet', default: String(d.utxoCountPerWallet), unit: 'count', defaultValue: d.utxoCountPerWallet, schema: numberOrFraction(1) },
    { name: 'bufferPct', meaning: 'safety buffer on top of the binding constraint, %', default: String(d.bufferPct), unit: '%', defaultValue: d.bufferPct, schema: numberOrFraction() },
    { name: 'priceMultiple', meaning: 'overall price as a multiple of the ledger minimum (fee-spike scenarios)', default: `${d.priceMultiple} (today's price)`, unit: 'none (a multiplier)', defaultValue: d.priceMultiple, schema: numberOrFraction() },
    { name: 'regime', meaning: `the resource the network is short on: ${params.scenarios.map((s) => `\`${s.id}\``).join(', ')}`, default: `\`${d.regime}\` (today's)`, unit: 'text', defaultValue: d.regime, schema: { type: 'string', enum: params.scenarios.map((s) => s.id) } },
  ];
}

// With no peakTxPerHour given, the page's default peak can be more than a small
// app's whole day. Then the peak takes a third of the day's transactions:
// peakTxPerHour = daily total / (3 x peakHours x max(peakCountPerDay, 1)).
export const scaledPeak = (total, peakHours, peakCountPerDay) => (peakHours > 0 ? +(total / (3 * peakHours * Math.max(peakCountPerDay, 1))).toPrecision(6) : 0);

// The peak to use when peakTxPerHour wasn't given (API) or hasn't been edited
// (page): the default if it fits the daily total, else the scaled peak, with the
// note both show. Shared so the page and the API can't disagree.
export function defaultPeak({ total, peakHours, peakCountPerDay, defaultPerHour }) {
  if (!(defaultPerHour * peakHours * peakCountPerDay > total * (1 + 1e-9))) return { peakTxPerHour: defaultPerHour, note: null };
  const scaled = scaledPeak(total, peakHours, peakCountPerDay);
  return {
    peakTxPerHour: scaled,
    note: `peakTxPerHour wasn't given, and the default (${defaultPerHour}/h × ${peakHours} h × ${+peakCountPerDay.toPrecision(6)} a day) is more than the daily total (${+total.toPrecision(6)}), so the peak was set to a third of the day's transactions: ${scaled}/h.`,
  };
}

// "12", "0.5" or a fraction such as "1/14".
const parseNumber = (s) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(s);
  const n = m ? Number(m[1]) / Number(m[2]) : s.trim() === '' ? NaN : Number(s);
  return n;
};

// The API and the MCP tool need tx: there is no sensible default volume, so the
// caller must ask. (The page alone falls back to its default mix.)
export const txRequiredMessage = (presets) => `tx is required: ask the user which transaction types their app sends and how many of each per day, then give one tx=<type>:<per day> per type (for example tx=call_typical:1000). Types: ${presets.presets.map((p) => p.id).join(', ')}. There is no default.`;

// query: URLSearchParams (or anything with getAll/get). Returns { inputs, errors }.
// requireTx: the API's rule (no tx is an error); the page passes false.
export function parseQuery(query, { params, presets }, { requireTx = false } = {}) {
  const d = defaults(params), errors = [];
  const ids = new Set(presets.presets.map((p) => p.id));
  const inputs = { ...d };
  const tx = query.getAll('tx');
  if (!tx.length && requireTx) errors.push(txRequiredMessage(presets));
  if (tx.length) {
    inputs.tx = [];
    for (const t of tx) {
      const m = /^([a-z0-9_]+):(.+)$/i.exec(t.trim());
      if (m && PRESET_ALIASES[m[1]]) m[1] = PRESET_ALIASES[m[1]];
      const perDay = m ? parseNumber(m[2]) : NaN;
      if (!m || !ids.has(m[1])) errors.push(`tx=${t}: unknown transaction type; one of ${[...ids].join(', ')}`);
      else if (!Number.isFinite(perDay) || perDay < 0) errors.push(`tx=${t}: per-day count must be a number ≥ 0`);
      else inputs.tx.push({ presetId: m[1], txPerDay: perDay });
    }
  }
  const given = (k) => query.get(k) != null || (aliasOf[k] != null && query.get(aliasOf[k]) != null);
  for (const k of NUMERIC) {
    const old = aliasOf[k];
    if (old && query.get(old) != null && query.get(k) != null) { errors.push(`${old} and ${k}: give only ${k} (${old} is its old name)`); continue; }
    const name = old && query.get(old) != null ? old : k;
    const v = query.get(name);
    if (v == null) continue;
    if (k === 'peakDayTx' && v.trim() === '') { inputs.peakDayTx = null; continue; }
    const n = parseNumber(v);
    if (!Number.isFinite(n) || n < 0) errors.push(`${name}=${v}: must be a number ≥ 0`);
    else inputs[k] = n;
  }
  if (inputs.utxoCountPerWallet < 1) errors.push('utxoCountPerWallet: must be at least 1');
  const regime = query.get('regime');
  if (regime != null) {
    if (params.scenarios.some((s) => s.id === regime)) inputs.regime = regime;
    else errors.push(`regime=${regime}: one of ${params.scenarios.map((s) => s.id).join(', ')}`);
  }
  const notes = [];
  const peakTxPerHourGiven = given('peakTxPerHour');
  if (!peakTxPerHourGiven && !errors.length) {
    const total = inputs.tx.reduce((a, t) => a + t.txPerDay, 0);
    const p = defaultPeak({ total, peakHours: inputs.peakHours, peakCountPerDay: inputs.peakCountPerDay, defaultPerHour: d.peakTxPerHour });
    inputs.peakTxPerHour = p.peakTxPerHour;
    if (p.note) notes.push(p.note);
  }
  return { inputs, errors, notes, peakTxPerHourGiven };
}

// The query string for a set of inputs, omitting values equal to the defaults
// unless listed in keep. tx pairs are always written unless they equal the
// page's default mix; withTx writes them anyway (API links, which need tx).
export function toQuery(inputs, params, { keep = [], withTx = false } = {}) {
  const d = defaults(params), q = new URLSearchParams();
  const sameTx = JSON.stringify(inputs.tx) === JSON.stringify(d.tx);
  if (!sameTx || withTx) for (const t of inputs.tx) q.append('tx', `${t.presetId}:${+t.txPerDay.toPrecision(12)}`);
  for (const k of NUMERIC) {
    const v = inputs[k];
    if (!keep.includes(k) && (v === d[k] || (v == null && d[k] == null))) continue;
    if (k === 'peakDayTx' && v == null) continue;
    q.set(k, k === 'peakCountPerDay' && v > 0 && v < 1 && Number.isInteger(+(1 / v).toFixed(9)) ? `1/${+(1 / v).toFixed(9)}` : String(+v.toPrecision(12)));
  }
  if (inputs.regime !== d.regime) q.set('regime', inputs.regime);
  // ':' and '/' are legal in a query; keep them readable.
  return q.toString().replace(/%3A/gi, ':').replace(/%2F/gi, '/');
}

// budget() input for a set of interpreted inputs.
export function budgetInput(inputs, { params, presets }, nightUsd = 0) {
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  const scenario = params.scenarios.find((s) => s.id === inputs.regime);
  return {
    rows: inputs.tx.map((t) => ({ presetId: t.presetId, frac: by[t.presetId].frac, recipients: by[t.presetId].recipients, txPerDay: t.txPerDay })),
    price: params.minBlockPrice * inputs.priceMultiple, factors: scenario.factors, dust: params.dust,
    bufferPct: inputs.bufferPct, nightUsd, peakTxPerHour: inputs.peakTxPerHour, peakHours: inputs.peakHours,
    peaksPerDay: inputs.peakCountPerDay, peakDayTx: inputs.peakDayTx, inflightSeconds: inputs.inflightSeconds, utxosPerWallet: inputs.utxoCountPerWallet,
  };
}

// The same warnings the page shows, as codes and sentences.
export function warnings(b, inputs) {
  const w = [];
  if (b.surplusPerDay < 0) w.push({ code: 'deficit', message: `Generation falls short of burn by ${b.surplusPerDay.toFixed(2)} DUST/day.` });
  if (b.noSurplus) w.push({ code: 'noSurplus', message: 'Generation doesn’t exceed burn, so there’s no surplus to refill the reservoir after a peak.' });
  if (!b.noSurplus && !b.refillBeforeNextPeak) w.push({ code: 'noRefillBeforeNextPeak', message: 'The reservoir won’t refill before the next peak.' });
  if (b.burstHoursCovered < inputs.peakHours) w.push({ code: 'reservoirRunsOut', message: 'The reservoir runs out before the peak ends.' });
  if (b.utxoTooSmall) w.push({ code: 'utxoTooSmall', message: `Each UTXO holds less than the largest fee in the mix (${b.maxFee.toFixed(4)} DUST) when full. Use fewer, larger UTXOs.` });
  if (!b.utxoTooSmall && b.utxoPeakAtRisk) w.push({ code: 'utxoPeakAtRisk', message: 'Each UTXO runs dry during the peak. Add NIGHT, or spread it over more UTXOs.' });
  return w;
}

const r = (n, d = 6) => (Number.isFinite(n) ? +n.toFixed(d) : null);

// The full answer for a set of interpreted inputs.
export function estimate(inputs, { params, presets }) {
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  const input = budgetInput(inputs, { params, presets });
  const b = budget(input);
  const { capPerNight, perNightPerDay, timeToCapS } = dustRates(params.dust);
  const scenario = params.scenarios.find((s) => s.id === inputs.regime);
  const query = toQuery(inputs, params);
  const base = {
    inputs: { ...inputs, tx: inputs.tx.map((t) => ({ ...t, label: by[t.presetId].label })) },
    parameters: {
      asOfBlock: params.height, asOfDate: params.timestamp, network: params.network, ledger: params.ledger,
      overallPriceDustPerFullBlock: params.overallPrice, minBlockPriceDustPerFullBlock: params.minBlockPrice, priceUsedDustPerFullBlock: input.price,
      regime: inputs.regime, factors: scenario.factors,
      dust: { dustCapPerNight: capPerNight, dustPerNightPerDay: perNightPerDay, timeToCapSeconds: timeToCapS },
      blockTimeSeconds: params.blockTimeS,
    },
    modelVersion: MODEL_VERSION,
    apiVersion: API_VERSION,
    pageUrl: `${SITE}/${query ? `?${query}` : ''}`,
    method: `${SITE}/sizing.md`,
  };
  if (!b.valid) return { ok: false, error: b.error, ...base };
  return {
    ok: true,
    recommendedNight: r(b.nightRecommended, 2),
    sizedBy: b.sizedBy,
    constraints: {
      nightForDailyBurn: r(b.nightEquilibrium, 2), nightForPeakRefill: r(b.nightForRefill, 2), nightForPeakReservoir: r(b.nightForReservoir, 2),
      nightForPeakDay: r(b.nightForPeakDay, 2), nightLargestConstraint: r(b.nightUnbuffered, 2), bufferPct: inputs.bufferPct,
    },
    dailyDustBurn: r(b.dailyBurn, 4),
    dailyDustGeneration: r(b.dailyGeneration, 4),
    txPerDay: r(b.txPerDay, 4),
    averageFeeDust: r(b.avgFee, 6),
    feePerTransaction: b.priced.map((p) => ({ presetId: p.presetId, label: by[p.presetId].label, what: by[p.presetId].what, txPerDay: p.txPerDay, feeDust: r(p.fee, 6), dailyDust: r(p.dailyDust, 4) })),
    wallets: {
      txInFlightAtPeak: b.concurrent, walletCount: b.walletsNeeded, utxoCountPerWallet: b.utxos, utxoCount: b.totalUtxos,
      nightPerWallet: r(b.nightPerWallet, 2), nightPerUtxo: r(b.nightPerUtxo, 2), dustPerUtxoWhenFull: r(b.utxoReservoirDust, 4), largestFeeDust: r(b.maxFee, 6),
    },
    reservoir: {
      fullDust: r(b.reservoirDust, 2), usedByWorstStretchDust: r(b.peakDrain, 2),
      refillHours: r(b.refillHours, 2), runwayDaysWithoutGeneration: r(b.runwayDaysNoGeneration, 2),
    },
    warnings: warnings(b, inputs),
    ...base,
  };
}

// What to do with an answer, in order, one plain sentence with a link each. The
// numbers come from the answer itself (and, for the fee spike, the same inputs at
// twice the price), so an assistant can relay the steps as they are.
export const DOCS_CNIGHT = 'https://docs.midnight.network/guides/manage-dust#dust-from-night-held-on-cardano';
export const SPLIT_TOOL = 'https://github.com/mbs-midnight/night-sponsor-kit#readme';
export const CARDANO_WAIT_HOURS = 12; // Midnight's stability delay for Cardano registrations and cNIGHT moves
const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d }) : '∞');
const hoursText = (h) => (h < 48 ? `about ${fmt(Math.ceil(h), 0)} h` : `about ${fmt(Math.ceil(h), 0)} h (${fmt(h / 24, 1)} days)`);

// Hours from the split being seen until every UTXO is ready. Sized by daily burn,
// a UTXO is ready once it holds its share of the worst stretch (or the largest fee,
// if more); sized by a peak, only when full. The same rule as night-sponsor-kit's plan.
export function rampHours(body) {
  const { dustPerNightPerDay, timeToCapSeconds } = body.parameters.dust;
  const capHours = timeToCapSeconds / 3600;
  if (body.sizedBy !== 'daily burn') return { hours: capHours, readyAt: 'full' };
  const perUtxoPerDay = body.wallets.nightPerUtxo * dustPerNightPerDay;
  const share = Math.max(body.wallets.largestFeeDust ?? 0, (body.reservoir.usedByWorstStretchDust ?? 0) / body.wallets.utxoCount);
  const hours = perUtxoPerDay > 0 ? Math.min(capHours, (share / perUtxoPerDay) * 24) : capHours;
  return { hours, readyAt: 'share' };
}

export function nextSteps(status, body, inputs, ctx) {
  if (status === 400) return [`Fix the inputs listed in errors and call again; every parameter, its unit and its default are at ${SITE}/sizing.md.`];
  if (status === 422) return [`Fix the inconsistency in error.message and call again; how the peak inputs fit together is at ${SITE}/sizing.md.`];
  const w = body.wallets, wait = CARDANO_WAIT_HOURS;
  if (!(body.recommendedNight > 0)) return [`This mix burns no DUST, so there is no NIGHT to hold or register; enter the transactions the app sends each day (${body.pageUrl}).`];
  const wallets = w.walletCount === 1 ? 'the wallet' : `each of the ${fmt(w.walletCount, 0)} wallets`;
  const ramp = rampHours(body);
  const doubled = estimate({ ...inputs, priceMultiple: inputs.priceMultiple * 2 }, ctx);
  const doubleMin = Math.round(blocksToMultiply(2, 0.75, ctx.params.priceAdjustmentA) * ctx.params.blockTimeS / 60);
  const spikeUrl = `${SITE}/?${toQuery({ ...inputs, priceMultiple: inputs.priceMultiple * 2 }, ctx.params, { withTx: true })}`;
  return [
    `Register the cNIGHT in ${wallets} once in the cNIGHT-generates-DUST (cNgD) DApp: one registration per stake address, and never register again while you wait, because a second registration for the same stake address stops DUST for both (${DOCS_CNIGHT}).`,
    `Wait about ${wait} h until Midnight sees the registration (${DOCS_CNIGHT}).`,
    w.utxoCount > 1
      ? `Then split the cNIGHT into ${fmt(w.utxoCount, 0)} equal UTXOs of about ${fmt(w.nightPerUtxo)} NIGHT${w.walletCount > 1 ? ` (${fmt(w.utxoCountPerWallet, 0)} in each wallet)` : ''}, at an address with the registered stake key, because registration merged it into one UTXO and each UTXO carries one transaction in flight (${SPLIT_TOOL}).`
      : `No split is needed: the plan is one UTXO of about ${fmt(w.nightPerUtxo)} NIGHT, which is what registration leaves (${SPLIT_TOOL}).`,
    ...(w.utxoCount > 1 ? [`Wait about ${wait} h more until Midnight sees the split (${DOCS_CNIGHT}).`] : []),
    `Then the DUST ramps up from zero: ${ramp.readyAt === 'full' ? 'this plan is sized by a peak, so it is ready when every UTXO is full' : 'this plan is sized by daily burn, so it is ready when every UTXO holds its share of the worst stretch'}, ${hoursText(ramp.hours)} after the ${w.utxoCount > 1 ? 'split' : 'registration'} is seen and ${hoursText(ramp.hours + wait * (w.utxoCount > 1 ? 2 : 1))} after you register (${body.pageUrl}).`,
    `Keep headroom for fee spikes: busy blocks can double the price in about ${doubleMin} minutes, and at twice today's price this mix needs about ${fmt(doubled.recommendedNight)} NIGHT instead of ${fmt(body.recommendedNight)} (${spikeUrl}).`,
  ];
}

// The API's answer for a query (URLSearchParams): HTTP status and JSON body. Used
// by GET /api/estimate, the MCP tool, and the examples in sizing.md and openapi.json.
export function answer(query, ctx) {
  const { inputs, errors, notes } = parseQuery(query, ctx, { requireTx: true });
  if (errors.length) {
    const body = { ok: false, errors, apiVersion: API_VERSION, docs: `${SITE}/sizing.md` };
    body.nextSteps = nextSteps(400, body, null, ctx);
    return { status: 400, body };
  }
  const body = estimate(inputs, ctx);
  const status = body.ok ? 200 : 422;
  body.notes = notes;
  body.nextSteps = nextSteps(status, body, inputs, ctx);
  return { status, body };
}

// For the browser: inputs from location.search, falling back to defaults on any error.
// The page's initial inputs for a URL search string (main.jsx, and the test that
// the page agrees with the API): null when the URL has no inputs, else what the
// API would read, plus whether peakTxPerHour was given. Values it can't read fall
// back to the defaults.
export function pageInitial(search, ctx) {
  const query = new URLSearchParams(search);
  if (![...query.keys()].length) return null;
  const { inputs, peakTxPerHourGiven } = parseQuery(query, ctx);
  return { ...inputs, peakTxPerHourGiven };
}
