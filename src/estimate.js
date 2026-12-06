// estimate.js -- one set of inputs, three uses: GET /api/estimate (api/estimate.js),
// the page's shareable URL (App.jsx), and the worked examples in /sizing.md. The
// numbers always come from budget() in model.js; this file only parses, applies the
// page's defaults, and shapes the answer.
import { budget, feeDust, dustRates } from './model.js';

export const SITE = 'https://night-fee-estimator.vercel.app';
export const MODEL_VERSION = '3.1.0'; // bump when budget()'s method changes

// The page's defaults. inflightSeconds and priceMultiple depend on params.
export function defaults(params) {
  return {
    tx: [{ presetId: 'call_typical', perDay: 1000 }, { presetId: 'transfer_guaranteed', perDay: 200 }],
    peakPerHour: 300, peakHours: 2, peaksPerDay: 1, peakDayTx: null,
    inflightSeconds: params.inflightProxy?.p90S ?? 30, utxosPerWallet: 10, bufferPct: 25,
    priceMultiple: params.overallPrice / params.minBlockPrice,
    regime: params.scenarios.find((s) => s.current).id,
  };
}
export const NUMERIC = ['peakPerHour', 'peakHours', 'peaksPerDay', 'peakDayTx', 'inflightSeconds', 'utxosPerWallet', 'bufferPct', 'priceMultiple'];

// The API's parameters, for the docs (sizing.md, llms.txt). Every query parameter
// parseQuery reads is here; a test checks the two lists agree.
export function apiParameters(params) {
  const d = defaults(params);
  return [
    { name: 'tx', meaning: 'one transaction type and its count per day, `<type>:<per day>`; repeat for each type', default: d.tx.map((t) => `\`${t.presetId}:${t.perDay}\``).join(' + ') },
    { name: 'peakPerHour', meaning: 'transactions per hour at the peak (part of the daily totals, not extra)', default: `${d.peakPerHour}, scaled down when that is more than the daily total (see below)` },
    { name: 'peakHours', meaning: 'how long a peak lasts, hours', default: String(d.peakHours) },
    { name: 'peaksPerDay', meaning: 'how often the peak comes; a fraction such as `1/7` for weekly', default: String(d.peaksPerDay) },
    { name: 'peakDayTx', meaning: 'every transaction on a peak day, the peak included; only when activity stays high around the peak', default: 'none (peakPerHour × peakHours)' },
    { name: 'inflightSeconds', meaning: 'seconds from building a transaction to its block', default: `${d.inflightSeconds} (mainnet p90 for contract calls; an upper bound)` },
    { name: 'utxosPerWallet', meaning: 'NIGHT UTXOs per sponsoring wallet', default: String(d.utxosPerWallet) },
    { name: 'bufferPct', meaning: 'safety buffer on top of the binding constraint, %', default: String(d.bufferPct) },
    { name: 'priceMultiple', meaning: 'overall price as a multiple of the ledger minimum (fee-spike scenarios)', default: `${d.priceMultiple} (today's price)` },
    { name: 'regime', meaning: `the resource the network is short on: ${params.scenarios.map((s) => `\`${s.id}\``).join(', ')}`, default: `\`${d.regime}\` (today's)` },
  ];
}

// With no peakPerHour given, the page's default peak can be more than a small
// app's whole day. Then the peak takes a third of the day's transactions:
// peakPerHour = daily total / (3 x peakHours x max(peaksPerDay, 1)).
export const scaledPeak = (total, peakHours, peaksPerDay) => (peakHours > 0 ? +(total / (3 * peakHours * Math.max(peaksPerDay, 1))).toPrecision(6) : 0);

// The peak to use when peakPerHour wasn't given (API) or hasn't been edited
// (page): the default if it fits the daily total, else the scaled peak, with the
// note both show. Shared so the page and the API can't disagree.
export function defaultPeak({ total, peakHours, peaksPerDay, defaultPerHour }) {
  if (!(defaultPerHour * peakHours * peaksPerDay > total * (1 + 1e-9))) return { peakPerHour: defaultPerHour, note: null };
  const scaled = scaledPeak(total, peakHours, peaksPerDay);
  return {
    peakPerHour: scaled,
    note: `peakPerHour wasn't given, and the default (${defaultPerHour}/h × ${peakHours} h × ${+peaksPerDay.toPrecision(6)} a day) is more than the daily total (${+total.toPrecision(6)}), so the peak was set to a third of the day's transactions: ${scaled}/h.`,
  };
}

// "12", "0.5" or a fraction such as "1/14".
const parseNumber = (s) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(s);
  const n = m ? Number(m[1]) / Number(m[2]) : s.trim() === '' ? NaN : Number(s);
  return n;
};

// query: URLSearchParams (or anything with getAll/get). Returns { inputs, errors }.
export function parseQuery(query, { params, presets }) {
  const d = defaults(params), errors = [];
  const ids = new Set(presets.presets.map((p) => p.id));
  const inputs = { ...d };
  const tx = query.getAll('tx');
  if (tx.length) {
    inputs.tx = [];
    for (const t of tx) {
      const m = /^([a-z0-9_]+):(.+)$/i.exec(t.trim());
      const perDay = m ? parseNumber(m[2]) : NaN;
      if (!m || !ids.has(m[1])) errors.push(`tx=${t}: unknown transaction type; one of ${[...ids].join(', ')}`);
      else if (!Number.isFinite(perDay) || perDay < 0) errors.push(`tx=${t}: per-day count must be a number ≥ 0`);
      else inputs.tx.push({ presetId: m[1], perDay });
    }
  }
  for (const k of NUMERIC) {
    const v = query.get(k);
    if (v == null) continue;
    if (k === 'peakDayTx' && v.trim() === '') { inputs.peakDayTx = null; continue; }
    const n = parseNumber(v);
    if (!Number.isFinite(n) || n < 0) errors.push(`${k}=${v}: must be a number ≥ 0`);
    else inputs[k] = n;
  }
  if (inputs.utxosPerWallet < 1) errors.push('utxosPerWallet: must be at least 1');
  const regime = query.get('regime');
  if (regime != null) {
    if (params.scenarios.some((s) => s.id === regime)) inputs.regime = regime;
    else errors.push(`regime=${regime}: one of ${params.scenarios.map((s) => s.id).join(', ')}`);
  }
  const notes = [];
  const peakPerHourGiven = query.get('peakPerHour') != null;
  if (!peakPerHourGiven && !errors.length) {
    const total = inputs.tx.reduce((a, t) => a + t.perDay, 0);
    const p = defaultPeak({ total, peakHours: inputs.peakHours, peaksPerDay: inputs.peaksPerDay, defaultPerHour: d.peakPerHour });
    inputs.peakPerHour = p.peakPerHour;
    if (p.note) notes.push(p.note);
  }
  return { inputs, errors, notes, peakPerHourGiven };
}

// The query string for a set of inputs, omitting values equal to the defaults
// unless listed in keep. tx pairs are always written unless they equal the
// default mix.
export function toQuery(inputs, params, { keep = [] } = {}) {
  const d = defaults(params), q = new URLSearchParams();
  const sameTx = JSON.stringify(inputs.tx) === JSON.stringify(d.tx);
  if (!sameTx) for (const t of inputs.tx) q.append('tx', `${t.presetId}:${+t.perDay.toPrecision(12)}`);
  for (const k of NUMERIC) {
    const v = inputs[k];
    if (!keep.includes(k) && (v === d[k] || (v == null && d[k] == null))) continue;
    if (k === 'peakDayTx' && v == null) continue;
    q.set(k, k === 'peaksPerDay' && v > 0 && v < 1 && Number.isInteger(+(1 / v).toFixed(9)) ? `1/${+(1 / v).toFixed(9)}` : String(+v.toPrecision(12)));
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
    rows: inputs.tx.map((t) => ({ presetId: t.presetId, frac: by[t.presetId].frac, recipients: by[t.presetId].recipients, txPerDay: t.perDay })),
    price: params.minBlockPrice * inputs.priceMultiple, factors: scenario.factors, dust: params.dust,
    bufferPct: inputs.bufferPct, nightUsd, peakTxPerHour: inputs.peakPerHour, peakHours: inputs.peakHours,
    peaksPerDay: inputs.peaksPerDay, peakDayTx: inputs.peakDayTx, inflightSeconds: inputs.inflightSeconds, utxosPerWallet: inputs.utxosPerWallet,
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
      overallPrice: params.overallPrice, minBlockPrice: params.minBlockPrice, priceUsed: input.price,
      regime: inputs.regime, factors: scenario.factors,
      dust: { capPerNight, generationPerNightPerDay: perNightPerDay, timeToCapSeconds: timeToCapS },
      blockTimeSeconds: params.blockTimeS,
    },
    modelVersion: MODEL_VERSION,
    pageUrl: `${SITE}/${query ? `?${query}` : ''}`,
    method: `${SITE}/sizing.md`,
  };
  if (!b.valid) return { ok: false, error: b.error, ...base };
  return {
    ok: true,
    recommendedNight: r(b.nightRecommended, 2),
    sizedBy: b.sizedBy,
    constraints: {
      dailyBurn: r(b.nightEquilibrium, 2), peakRefill: r(b.nightForRefill, 2), peakReservoir: r(b.nightForReservoir, 2),
      peakDay: r(b.nightForPeakDay, 2), largest: r(b.nightUnbuffered, 2), bufferPct: inputs.bufferPct,
    },
    dailyDustBurn: r(b.dailyBurn, 4),
    dailyDustGeneration: r(b.dailyGeneration, 4),
    transactionsPerDay: r(b.txPerDay, 4),
    averageFeeDust: r(b.avgFee, 6),
    feePerTransaction: b.priced.map((p) => ({ presetId: p.presetId, label: by[p.presetId].label, perDay: p.txPerDay, feeDust: r(p.fee, 6), dailyDust: r(p.dailyDust, 4) })),
    wallets: {
      inFlightAtPeak: b.concurrent, wallets: b.walletsNeeded, utxosPerWallet: b.utxos, totalUtxos: b.totalUtxos,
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

// For the browser: inputs from location.search, falling back to defaults on any error.
// The page's initial inputs for a URL search string (main.jsx, and the test that
// the page agrees with the API): null when the URL has no inputs, else what the
// API would read, plus whether peakPerHour was given. Values it can't read fall
// back to the defaults.
export function pageInitial(search, ctx) {
  const query = new URLSearchParams(search);
  if (![...query.keys()].length) return null;
  const { inputs, peakPerHourGiven } = parseQuery(query, ctx);
  return { ...inputs, peakPerHourGiven };
}
