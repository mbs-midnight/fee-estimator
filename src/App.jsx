import { useEffect, useMemo, useRef, useState } from 'react';
import presetsData from './presets.json';
import PARAMS from './params.json';
import { HEARTBEAT_URL, banner as bannerFor, stampText, calibrationLine } from './status.js';
import { switchHistory, fullBlockPhrase, mainnetToday, DIM_LABEL, deployScaleLine } from './copy.js';
import { EXAMPLE_NIGHT_USD, fetchNightUsd } from './price.js';
import LOCAL from './local_measurements.json';
import { defaults as defaultInputs, toQuery, defaultPeak, MCP_README } from './estimate.js';
import DUSTGEN_CHECK from '../data/dust_generation_check.json';
import {
  budget, feeDust, feeAnatomy, priceMultiplier, blocksToMultiply, clampFactors,
  SPECKS_PER_DUST, dustRates,
} from './model.js';

// Layout rule (2026-12): the calculator shows numbers and at most one line of
// text per control. Reasoning lives in a "Why?" disclosure next to what it
// explains, or in the "How this works" section (#how-this-works). Each fact is
// stated once; anywhere else links to it. Warnings are never collapsed.

const PRESETS = presetsData.presets;
const FLOOR = PARAMS.minBlockPrice;
const A = PARAMS.priceAdjustmentA;
const SCENARIOS = PARAMS.scenarios; // [current, ...what-ifs], built by scripts/refresh/build_params.mjs
const CURRENT = SCENARIOS.find((s) => s.current);
// Measured from mainnet by the daily refresh: block time (last 1,000 blocks) and DUST parameters.
const BLOCK_TIME_S = PARAMS.blockTimeS;
const { capPerNight: DUST_CAP_PER_NIGHT, perNightPerDay: DUST_PER_NIGHT_PER_DAY, timeToCapS: TIME_TO_CAP_S } = dustRates(PARAMS.dust);
const LIMITS = PARAMS.blockLimits;
const RATIO = 1 / PARAMS.costDimensionMinRatio;
const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
const PLURAL = { read: true, write: true };
const SWITCH_HISTORY = switchHistory(PARAMS.regimes, 2);
const fDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fDayRange = (a, b) => {
  const [da, ma] = fDay(a).split(' '), [db, mb] = fDay(b).split(' ');
  return ma === mb ? `${da}–${db} ${mb}` : `${fDay(a)} – ${fDay(b)}`;
};
const isMainnet = (p) => p.source.net === 'mainnet';
const sourceDominant = (p) => {
  const f = p.source.factors;
  return f ? Object.keys(f).reduce((a, b) => (f[a] >= f[b] ? a : b)) : null;
};
const isCarried = (p) => p.status?.state === 'carried';
const CALIBRATION = calibrationLine(presetsData);
// Every preset's fee is computed at today's parameters; only its shape (the
// five cost fractions) comes from the source transaction.
const shapeDate = (p) => (p.source.time ? fDay(p.source.time) : `block ${p.source.height.toLocaleString('en-US')}`);
const sourceLabel = (p) => (isMainnet(p)
  ? `Shape measured ${shapeDate(p)} (mainnet #${p.source.height.toLocaleString('en-US')}), priced today`
  : `Built on ${p.source.net}, priced at mainnet parameters`);
const carriedTitle = (p) => `Fewer than ${p.refresh?.minCount ?? 50} transactions of this family in the latest weekly window, so its shape is kept from ${shapeDate(p)}. The fee is still computed at today's parameters.`;

const PRICE_SCENARIOS = [
  ...(PARAMS.priceAboveFloor ? [{ id: 'live', label: `Live (${PARAMS.overallPrice.toFixed(2)})`, mult: PARAMS.overallPrice / FLOOR,
    desc: `Mainnet's median price over the last day.` }] : []),
  { id: 'floor', label: `Floor (${FLOOR})`, mult: 1,
    desc: PARAMS.priceAboveFloor ? 'The ledger-9 minimum block price.' : 'Mainnet’s price today, and wherever blocks stay under 50% full.' },
  // How long sustained 75%-full blocks take to multiply the price, from the live
  // price-adjustment parameter and the measured block time.
  ...[2, 5, 10].map((m) => ({ id: `x${m}`, label: `${m}×`, mult: m,
    desc: `About ${Math.round(blocksToMultiply(m, 0.75, A) * BLOCK_TIME_S / 60)} minutes of 75%-full blocks.${m === 10 ? ' There is no ceiling.' : ''}` })),
];

const fmt = (n, d = 2) => {
  if (!Number.isFinite(n)) return '∞';
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a < 0.001) return n.toExponential(2);
  if (a < 0.01) return n.toFixed(4);
  if (a < 1) return n.toFixed(3);
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return n.toLocaleString('en-US', { maximumFractionDigits: d });
};
// Proving times from the local devnet run (scripts/devnet, data/local_measurements.md).
const PROVE_ROWS = [
  ['Unshielded transfer', LOCAL.prove.unshieldedTransfer],
  ['DUST-only spend', LOCAL.prove.dustOnlySpend],
  ['Contract call (circuit + DUST spend)', { medianMs: LOCAL.prove.contractCallCircuit.medianMs + LOCAL.prove.contractCallDustSpend.medianMs, p90Ms: LOCAL.prove.contractCallCircuit.p90Ms + LOCAL.prove.contractCallDustSpend.p90Ms }],
  ['Shielded transfer, 2 outputs', LOCAL.prove.shieldedTransfer2Outputs],
];
const PROVE_MAX_MS = Math.max(...PROVE_ROWS.map(([, m]) => m.p90Ms));
// Midnight docs, Manage DUST: "Each NIGHT UTXO that generates DUST has one DUST UTXO", and
// DUST from cNIGHT "come[s] from the same ledger function".
const DOCS_DUST_UTXOS = 'https://docs.midnight.network/guides/manage-dust#dust-from-night-held-on-cardano';
// Which constraint set the headline, for the sentence under it.
const SIZED_BY_WHY = { 'daily peaks': 'Refilling between peaks', 'peak size': 'Lasting through the peak', 'peak day': 'Lasting through the peak day' };
const sec = (ms) => (ms < 1000 ? `${(ms / 1000).toFixed(2)} s` : `${(ms / 1000).toFixed(1)} s`);
const fInt = (n) => (Number.isFinite(n) ? Math.ceil(n).toLocaleString('en-US') : '∞');
const fHours = (h) => {
  if (!Number.isFinite(h)) return 'indefinitely';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
};
const fPct = (x) => `${x > 0 ? '+' : '−'}${Math.abs(x * 100) < 10 ? Math.abs(x * 100).toFixed(1) : Math.round(Math.abs(x * 100))}%`;

// A field: `hint` is one short visible line, only where it changes what
// someone would type; `help` is tap-to-expand (no hover tooltips).
function Field({ label, hint, help, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="field">
      <label>
        {label}
        {help && <button type="button" className="qmark" aria-expanded={open} aria-label={`About: ${label}`} onClick={() => setOpen((o) => !o)}>?</button>}
      </label>
      {children}
      {hint && <div className="hint">{hint}</div>}
      {help && open && <div className="help">{help}</div>}
    </div>
  );
}
function Num({ value, onChange, min = 0, step = 1, max }) {
  return (
    <input type="number" value={value} min={min} max={max} step={step}
      onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />
  );
}
function Stat({ k, v, s, tone }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className={'v' + (tone ? ' ' + tone : '')}>{v}</div>
      {s && <div className="s">{s}</div>}
    </div>
  );
}
function Why({ summary = 'Why?', children }) {
  return (
    <details className="why">
      <summary>{summary}</summary>
      <div className="why-body">{children}</div>
    </details>
  );
}
const See = ({ to, children }) => <a href={`#${to}`}>{children}</a>;

// Inputs come from the URL when it has any (main.jsx parses them with the same
// parser as /api/estimate), else the defaults; the URL follows every change, so a
// link reproduces the page. The pre-rendered build always uses the defaults.
const DEFAULT_INPUTS = defaultInputs(PARAMS);
// One line on deploy sizes, shared with sizing.md (src/copy.js deployScaleLine).
const deployLine = deployScaleLine(PRESETS, (p) => feeDust(p.frac, PARAMS.overallPrice, CURRENT.factors));
const priceScenarioFor = (mult) => (Math.abs(mult - DEFAULT_INPUTS.priceMultiple) < 1e-12
  ? (PARAMS.priceAboveFloor ? 'live' : 'floor')
  : PRICE_SCENARIOS.find((s) => Math.abs(s.mult - mult) < 1e-12)?.id ?? 'custom');

export default function App({ initial = null }) {
  const init = initial ?? DEFAULT_INPUTS;
  const [rows, setRows] = useState(() => (init.tx.length ? init.tx : DEFAULT_INPUTS.tx)
    .map((t, k) => ({ key: k + 1, presetId: t.presetId, txPerDay: t.txPerDay })));
  const [scenario, setScenario] = useState(() => priceScenarioFor(init.priceMultiple));
  const [heartbeat, setHeartbeat] = useState(undefined); // undefined: loading; null: unavailable
  useEffect(() => {
    let live = true;
    fetch(HEARTBEAT_URL, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((h) => { if (live) setHeartbeat(h); });
    return () => { live = false; };
  }, []);
  // #how-this-works and anything inside it: open the section and scroll there.
  const howRef = useRef(null);
  useEffect(() => {
    const go = () => {
      const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (target && howRef.current?.contains(target)) {
        howRef.current.open = true;
        requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
      }
    };
    go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, []);
  const notice = bannerFor(heartbeat, PARAMS);
  const stamp = stampText(heartbeat, PARAMS);
  const [customMult, setCustomMult] = useState(init.priceMultiple);
  const [fullness, setFullness] = useState(75);
  const [fullMinutes, setFullMinutes] = useState(20);
  const [bufferPct, setBufferPct] = useState(init.bufferPct);
  // NIGHT/USD: a dated example by default; live only when the user asks. Any
  // manual edit wins, including over a fetch that is still in flight.
  const [nightUsd, setNightUsdRaw] = useState(EXAMPLE_NIGHT_USD.usd);
  const [priceSrc, setPriceSrc] = useState({ kind: 'example' });
  const [priceBusy, setPriceBusy] = useState(false);
  const [priceError, setPriceError] = useState(null);
  const editSeq = useRef(0);
  const setNightUsd = (v) => { editSeq.current++; setNightUsdRaw(v); setPriceSrc({ kind: 'manual' }); setPriceError(null); };
  const useLivePrice = async () => {
    const seq = editSeq.current;
    setPriceBusy(true); setPriceError(null);
    const r = await fetchNightUsd();
    setPriceBusy(false);
    if (editSeq.current !== seq) return; // edited meanwhile: the edit wins
    if (r.ok) { setNightUsdRaw(Number(r.usd.toPrecision(4))); setPriceSrc({ kind: 'live', at: r.at }); }
    else setPriceError('Couldn’t fetch the price.');
  };
  const priceHint = priceSrc.kind === 'live'
    ? `CoinGecko, ${new Date(priceSrc.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
    : priceSrc.kind === 'manual' ? 'your value'
    : `example price, ${new Date(EXAMPLE_NIGHT_USD.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
  // Peak tx/h follows the API's small-volume rule (defaultPeak) until the user
  // edits it or the link gives it; after that it is never changed.
  const [peakTxEdited, setPeakTxEdited] = useState(Boolean(init.peakTxPerHourGiven));
  const [peakTxManual, setPeakTxManual] = useState(init.peakTxPerHour);
  const setPeakTxPerHour = (v) => { setPeakTxEdited(true); setPeakTxManual(v); };
  const [peakHours, setPeakHours] = useState(init.peakHours);
  const [peaksPerDay, setPeaksPerDay] = useState(init.peakCountPerDay);
  // null: not set, so the model uses peak tx/h x peak hours (no extra activity that day).
  const [peakDayTx, setPeakDayTx] = useState(init.peakDayTx);
  const [inflightSeconds, setInflightSeconds] = useState(init.inflightSeconds);
  const [utxosPerWallet, setUtxosPerWallet] = useState(init.utxoCountPerWallet);
  const [anatomyId, setAnatomyId] = useState('call_typical');
  const [regimeId, setRegimeId] = useState(init.regime);
  const regime = SCENARIOS.find((r) => r.id === regimeId);
  const FACTORS = regime.factors;

  const fullnessBlocks = Math.max(fullMinutes, 0) * 60 / BLOCK_TIME_S;
  const fullnessMult = Math.max(Math.pow(priceMultiplier(fullness / 100, A), fullnessBlocks), 1); // the floor holds below 50%
  const mult = scenario === 'custom' ? Math.max(customMult, 0)
    : scenario === 'fullness' ? fullnessMult
    : PRICE_SCENARIOS.find((s) => s.id === scenario).mult;
  const recoveryMinutes = fullnessMult > 1 ? blocksToMultiply(1 / fullnessMult, 1 - fullness / 100, A) * BLOCK_TIME_S / 60 : 0;
  const price = FLOOR * mult;

  const autoPeak = defaultPeak({
    total: rows.reduce((a, r) => a + r.txPerDay, 0), peakHours, peakCountPerDay: peaksPerDay, defaultPerHour: DEFAULT_INPUTS.peakTxPerHour,
  });
  const peakTxPerHour = peakTxEdited ? peakTxManual : autoPeak.peakTxPerHour;
  const peakNote = peakTxEdited ? null : autoPeak.note;

  // Keep the URL in step with the inputs (same names as /api/estimate). An
  // unedited peak is left out, so the link (and the API) apply the same rule; an
  // edited one is always written, even if it equals the default.
  const linkInputs = {
    tx: rows.map((r) => ({ presetId: r.presetId, txPerDay: r.txPerDay })),
    peakTxPerHour: peakTxEdited ? peakTxPerHour : DEFAULT_INPUTS.peakTxPerHour, peakHours, peakCountPerDay: peaksPerDay, peakDayTx,
    inflightSeconds, utxoCountPerWallet: utxosPerWallet, bufferPct, priceMultiple: mult, regime: regimeId,
  };
  const keep = peakTxEdited ? ['peakTxPerHour'] : [];
  const shareQuery = toQuery(linkInputs, PARAMS, { keep });
  // The API needs tx, so its link always carries the mix, even the default one.
  const apiQuery = toQuery(linkInputs, PARAMS, { keep, withTx: true });
  useEffect(() => {
    const next = `${location.pathname}${shareQuery ? `?${shareQuery}` : ''}${location.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, '', next);
  }, [shareQuery]);

  const plan = (factors, p) => budget({
    rows: rows.map((r) => ({ ...r, frac: byId[r.presetId].frac, recipients: byId[r.presetId].recipients })),
    price: p, factors, dust: PARAMS.dust, bufferPct, nightUsd, peakTxPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds, utxosPerWallet,
  });
  const live = useMemo(() => plan(FACTORS, price),
    [rows, price, FACTORS, bufferPct, nightUsd, peakTxPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds, utxosPerWallet]);
  // Deltas next to the headline, one per scenario axis.
  const atCurrentResource = useMemo(() => plan(CURRENT.factors, price), [rows, price, bufferPct, nightUsd, peakTxPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds, utxosPerWallet]);
  const atFloorPrice = useMemo(() => plan(FACTORS, FLOOR), [rows, FACTORS, bufferPct, nightUsd, peakTxPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds, utxosPerWallet]);
  // Inconsistent peak inputs give no sizing: the results stay at the last valid
  // ones, greyed out, until the inputs are fixed.
  const lastValid = useRef(null);
  if (live.valid) lastValid.current = {
    result: live,
    resourceDelta: regime.current ? 0 : live.nightRecommended / atCurrentResource.nightRecommended - 1,
    priceDelta: live.nightRecommended / atFloorPrice.nightRecommended - 1,
  };
  // A link can open with inconsistent inputs, so there may be no valid result
  // yet: grey out the same mix sized without its peak inputs.
  if (!lastValid.current) lastValid.current = {
    result: budget({
      rows: rows.map((r) => ({ ...r, frac: byId[r.presetId].frac, recipients: byId[r.presetId].recipients })),
      price, factors: FACTORS, dust: PARAMS.dust, bufferPct, nightUsd, peakTxPerHour: 0, peakHours: 0, peaksPerDay, peakDayTx: null, inflightSeconds, utxosPerWallet,
    }),
    resourceDelta: 0, priceDelta: 0,
  };
  const stale = !live.valid;
  const { result, resourceDelta, priceDelta } = lastValid.current;

  const anatomyPreset = byId[anatomyId];
  const anatomy = feeAnatomy(anatomyPreset.frac, price, FACTORS);
  const deficit = result.surplusPerDay < 0;
  const today = mainnetToday({ params: PARAMS, presets: presetsData, heartbeat, feeDust, clampFactors });
  const todayDim = DIM_LABEL[today.dominant];

  const update = (key, patch) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const remove = (key) => setRows((rs) => rs.filter((r) => r.key !== key));
  const add = () => setRows((rs) => [...rs, { key: Date.now(), presetId: 'call_light', txPerDay: 100 }]);

  return (
    <div className="wrap">
      <header>
        <div className="eyebrow">Midnight &middot; DUST sponsorship planning</div>
        <h1>NIGHT Estimator</h1>
        <p className="lede">
          How much NIGHT must a DApp hold to pay its users&rsquo; DUST fees indefinitely? Every fee here is computed
          with the ledger&rsquo;s own formula from the measured cost of a real mainnet transaction.
        </p>
        <p className="stamp">{stamp}</p>
        {notice && <div className={`banner banner-${notice.kind}`} role="status">{notice.text}</div>}
      </header>

      <div className="grid">
        <div>
          <section className="panel">
            <h2>Transaction mix</h2>
            {/* A plain table of fees, ahead of the form, for readers that extract text
                (the form's dropdowns would otherwise read as lists of options). Collapsed,
                so the panel looks as before; the full table is in How this works. */}
            <details className="why fee-table">
              <summary>Fee per transaction type on mainnet today</summary>
              <div className="why-body">
                <table className="plain">
                  <caption>DUST per transaction at the current price ({PARAMS.overallPrice}) with {DIM_LABEL[CURRENT.dominant]} the scarce resource, as of {fDate(PARAMS.timestamp)} (block {PARAMS.height.toLocaleString('en-US')})</caption>
                  <thead><tr><th>Transaction type</th><th className="num">Fee (DUST)</th></tr></thead>
                  <tbody>
                    {PRESETS.map((p) => <tr key={p.id}><td>{p.label}</td><td className="num">{feeDust(p.frac, PARAMS.overallPrice, CURRENT.factors).toFixed(4)}</td></tr>)}
                  </tbody>
                </table>
                <p className="small">{deployLine}</p>
              </div>
            </details>
            <div className="scroll">
              <table className="mix">
                <thead><tr><th>Shape</th><th className="num">Per day</th><th className="num">Fee / tx</th><th className="num">DUST / day</th><th /></tr></thead>
                <tbody>
                  {result.priced.map((r) => (
                    <tr key={r.key}>
                      <td>
                        <select value={r.presetId} onChange={(e) => update(r.key, { presetId: e.target.value })}>
                          {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                        </select>
                      </td>
                      <td className="num"><Num value={r.txPerDay} onChange={(v) => update(r.key, { txPerDay: v })} step={10} /></td>
                      <td className="num">{fmt(r.fee, 3)}</td>
                      <td className="num">{fmt(r.dailyDust)}</td>
                      <td>{rows.length > 1 && <button className="rm" onClick={() => remove(r.key)} aria-label="remove row">&times;</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.some((r) => r.presetId.startsWith('deploy_')) && <p className="hint">{deployLine}</p>}
            <button className="add" onClick={add}>+ add a shape</button>
            <Why summary="What are these shapes?">
              <p>Each is a real mainnet transaction, re-priced at today&rsquo;s parameters. <See to="shapes">The measured shapes</See> lists
              where each comes from.</p>
            </Why>
          </section>

          <section className="panel">
            <h2>Price scenario</h2>
            <div className="pills" role="group" aria-label="Price scenario">
              {PRICE_SCENARIOS.map((s) => (
                <button key={s.id} className="pill" aria-pressed={scenario === s.id} onClick={() => setScenario(s.id)}>{s.label}</button>
              ))}
              <button className="pill" aria-pressed={scenario === 'fullness'} onClick={() => setScenario('fullness')}>fullness + duration</button>
              <button className="pill" aria-pressed={scenario === 'custom'} onClick={() => setScenario('custom')}>custom</button>
            </div>
            {scenario === 'fullness' ? (
              <div style={{ marginTop: 10 }}>
                <div className="two">
                  <Field label="Sustained block fullness (%)" help="Below 50% the price only decays, so it stays at the floor.">
                    <Num value={fullness} onChange={setFullness} min={1} max={99} step={1} />
                  </Field>
                  <Field label="For how long (minutes)">
                    <Num value={fullMinutes} onChange={setFullMinutes} step={5} />
                  </Field>
                </div>
                <p className="line">
                  {fullness > 50
                    ? <>Price after {Math.round(fullnessBlocks)} blocks: <b>{fmt(fullnessMult, 2)}&times;</b> the floor; back to the floor in about {fmt(recoveryMinutes, 0)} min.</>
                    : <>At or below 50% full the price stays at the floor.</>}
                </p>
              </div>
            ) : scenario === 'custom' ? (
              <div style={{ maxWidth: 200, marginTop: 10 }}>
                <Field label="Multiple of the floor price"><Num value={customMult} onChange={setCustomMult} step={0.5} min={0} /></Field>
              </div>
            ) : (
              <p className="line"><code>overall_price</code> = {fmt(price, 2)}. {PRICE_SCENARIOS.find((s) => s.id === scenario).desc}</p>
            )}
            <Why summary="Why only the price changes">
              <p>Fees scale linearly with <code>overall_price</code>. The per-resource factors are already at
              their <See to="fee-factors">{fmt(RATIO, 0)}&times; ceiling</See>, so more of the same traffic raises only the price; fees move
              further only if the network starts filling a different resource, which the next choice covers.{' '}
              <See to="price-dynamics">How fast the price moves</See>.</p>
            </Why>

            <h3>Which resource is the network short on?</h3>
            <div className="pills scenario" role="group" aria-label="Which resource is the network short on?">
              {SCENARIOS.map((r) => (
                <button key={r.id} className="pill" aria-pressed={regimeId === r.id} onClick={() => setRegimeId(r.id)}>
                  {r.current ? (
                    <>Current: {DIM_LABEL[r.dominant]} <span className="tag">live</span>{!r.settled && <span className="tag tag-warn">unsettled</span>}
                      {r.since && <span className="pill-note">since {fDay(r.since)}</span>}</>
                  ) : (
                    <>What if {DIM_LABEL[r.dominant]} {PLURAL[r.dominant] ? 'are' : 'is'} the bottleneck?</>
                  )}
                </button>
              ))}
            </div>
            {!CURRENT.settled && (
              <p className="line warnline" role="status">The factors are moving right now; &ldquo;current&rdquo; uses the last day&rsquo;s median.</p>
            )}
            <Why summary="What this changes">
              <p>The price is for one <em>full block</em>; a transaction pays for the fraction it uses.{' '}
              {regime.current ? 'Right now' : 'In this scenario'} {DIM_LABEL[regime.dominant]} cost{PLURAL[regime.dominant] ? '' : 's'}{' '}
              {fmt(regime.factors[regime.dominant] / Math.min(...Object.values(regime.factors)), 1)}&times; the cheapest resources,
              so {fullBlockPhrase(regime.dominant)} about {fmt(price * FACTORS[regime.dominant], 1)} DUST.
              {byId.deploy_medium && <> A medium contract deployment that writes {(byId.deploy_medium.frac.bytes_written * 100).toFixed(0)}% of the block&rsquo;s
              write budget costs {fmt(feeDust(byId.deploy_medium.frac, price, FACTORS), 2)} DUST{regime.current ? '' : ` (${fmt(feeDust(byId.deploy_medium.frac, price, CURRENT.factors), 2)} DUST under the current scenario)`}.</>}{' '}
              <See to="fee-factors">Why the busiest resource costs more</See>.</p>
            </Why>
          </section>

          <section className="panel">
            <h2>Peak load &amp; buffer</h2>
            <div className={'three' + (stale ? ' invalid' : '')}>
              <Field label="Peak tx per hour" hint="Part of your daily total, not extra."
                help="The busiest hour you expect to sponsor. These transactions are already counted in the per-day volumes above; the peak only says how they bunch up.">
                <Num value={peakTxPerHour} onChange={setPeakTxPerHour} step={50} />
              </Field>
              <Field label="Peak lasts (hours)"><Num value={peakHours} onChange={setPeakHours} step={0.5} /></Field>
              <Field label="Peaks per day" help="How often the peak repeats. Used to check that the reservoir refills before the next one.">
                <Num value={peaksPerDay} onChange={setPeaksPerDay} min={0} step={1} />
              </Field>
            </div>
            <div className={'two' + (stale ? ' invalid' : '')}>
              <Field label="Transactions on a peak day"
                hint={peakDayTx == null
                  ? 'Optional. Default: peak tx/h × peak hours.'
                  : peaksPerDay >= 1 ? 'Every day has a peak at this frequency, so your daily total already covers it.' : 'Every transaction that day, the peak included.'}
                help={<>Use this when activity stays high for the rest of the day around your peak hours. Count every transaction that day, the
                  peak included; peak transactions per hour still sets how many are in flight at once. <See to="peak-day">How the peak day is sized</See></>}>
                <div className="price-row">
                  <Num value={peakDayTx ?? Math.round(peakTxPerHour * peakHours)} onChange={setPeakDayTx} step={100} />
                  {peakDayTx != null && <button type="button" className="pill price-live" onClick={() => setPeakDayTx(null)}>Use default</button>}
                </div>
              </Field>
            </div>
            {peakNote && <p className="line peak-note" role="status">{peakNote}</p>}
            {stale && <p className="field-error" role="alert">{live.error.message}</p>}
            <div className="two">
              <Field label="Seconds per transaction in flight"
                hint={PARAMS.inflightProxy ? `Default ${PARAMS.inflightProxy.p90S} s, an upper bound measured on mainnet. Real time in flight is lower.` : 'Prove + submit + confirm.'}
                help={<>Proving takes under {Math.ceil(PROVE_MAX_MS / 1000)} s on a recent laptop; the rest is waiting for blocks (one every {BLOCK_TIME_S} s).
                  The default comes from mainnet and is refreshed weekly. <See to="time-in-flight">Time in flight</See></>}>
                <Num value={inflightSeconds} onChange={setInflightSeconds} step={5} />
              </Field>
              <Field label="NIGHT UTXOs per wallet" hint="One transaction in flight per UTXO."
                help="Keep them equal-sized; see Wallets & UTXOs for why.">
                <Num value={utxosPerWallet} onChange={setUtxosPerWallet} min={1} step={1} />
              </Field>
            </div>
            <div className="two">
              <Field label="Safety buffer (%)" help="Extra NIGHT above the exact equilibrium."><Num value={bufferPct} onChange={setBufferPct} step={5} /></Field>
            </div>
          </section>

          <section className="panel">
            <h2>Where the fee comes from</h2>
            <Field label="Shape">
              <select value={anatomyId} onChange={(e) => setAnatomyId(e.target.value)}>
                {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Field>
            <div className="hint">
              {sourceLabel(anatomyPreset)} &middot; {anatomyPreset.source.bytes.toLocaleString('en-US')} B &middot; {anatomyPreset.source.bytesWritten.toLocaleString('en-US')} B written
              {isCarried(anatomyPreset) && <span className="tag tag-muted" title={carriedTitle(anatomyPreset)}>carried forward</span>}
            </div>
            <div className="anatomy">
              {presetsData.dims.map((d) => {
                const share = anatomyPreset.frac[d];
                const isUtil = d === anatomy.utilDim;
                const isMaxed = ['read_time', 'compute_time', 'block_usage'].includes(d) && !isUtil;
                return (
                  <div className="bar-row" key={d}>
                    <div className="n">{d}</div>
                    <div className="track"><div className={'fill' + (isMaxed ? ' dim' : '')} style={{ width: `${Math.min(share * 100 * 4, 100)}%` }} /></div>
                    <div className="val">{(share * 100).toFixed(3)}%</div>
                  </div>
                );
              })}
            </div>
            <table className="plain">
              <tbody>
                <tr><td>max(read, compute, size) &middot; <code>{anatomy.utilDim}</code></td><td className="num">{fmt(anatomy.utilDust, 4)} DUST</td><td className="num">{(anatomy.utilShare * 100).toFixed(0)}%</td></tr>
                <tr><td>state written</td><td className="num">{fmt(anatomy.writeDust, 4)} DUST</td><td className="num">{(anatomy.writeShare * 100).toFixed(0)}%</td></tr>
                <tr><td>storage churn</td><td className="num">{fmt(anatomy.churnDust, 4)} DUST</td><td className="num">{(anatomy.churnShare * 100).toFixed(0)}%</td></tr>
                <tr><td><b>fee at this price</b></td><td className="num"><b>{fmt(anatomy.totalDust, 4)} DUST</b></td><td /></tr>
                {isMainnet(anatomyPreset) && (() => {
                  const charged = fmt(Number(anatomyPreset.source.feeSpeck) / SPECKS_PER_DUST, 4);
                  const srcDom = sourceDominant(anatomyPreset);
                  const atFloor = Math.abs(anatomyPreset.source.price / FLOOR - 1) < 0.01;
                  const text = srcDom === regime.dominant && regime.settled && mult === 1 && atFloor
                    ? `mainnet charged ${charged} DUST`
                    : `charged ${charged} DUST on mainnet when ${srcDom ? DIM_LABEL[srcDom] : 'its block’s'} dominated`
                      + `${atFloor ? ' at the floor' : ` at price ${fmt(anatomyPreset.source.price, 3)}`}, block ${anatomyPreset.source.height.toLocaleString('en-US')}`;
                  return <tr><td colSpan={3} className="muted">{text}</td></tr>;
                })()}
              </tbody>
            </table>
            <Why summary="How to read this">
              <p>{anatomyPreset.note}</p>
              <p>Bars are each cost as a share of its block limit, drawn at 4&times; scale. Of the three time and size dimensions only the
              largest (<code>{anatomy.utilDim}</code>) is charged; the others are faded. Writes and churn are always added.{' '}
              <See to="formula">The formula</See>.</p>
            </Why>
          </section>
        </div>

        <div className={'sticky' + (stale ? ' stale' : '')} aria-live="polite">
          {stale && <p className="stale-note">Last valid result. Fix the peak inputs to update it.</p>}
          <div className={'hero' + (deficit ? ' deficit' : '')}>
            <div className="label">Hold this much NIGHT</div>
            <div className="big" data-night={result.nightRecommended.toFixed(2)}>{fInt(result.nightRecommended)}<small>NIGHT</small></div>
            {(Math.abs(resourceDelta) > 0.0005 || Math.abs(priceDelta) > 0.0005) && (
              <div className="deltas">
                {Math.abs(resourceDelta) > 0.0005 && <span className={'delta ' + (resourceDelta > 0 ? 'up' : 'down')}>{fPct(resourceDelta)} NIGHT vs current</span>}
                {Math.abs(priceDelta) > 0.0005 && <span className={'delta ' + (priceDelta > 0 ? 'up' : 'down')}>{fPct(priceDelta)} NIGHT vs floor</span>}
              </div>
            )}
            <div className="sub">
              Burns {fmt(result.dailyBurn)} DUST/day, generates {fmt(result.dailyGeneration)}
              {deficit ? <b> &mdash; a deficit of {fmt(-result.surplusPerDay)} DUST/day</b> : null}.
              Equilibrium {fInt(result.nightEquilibrium)} NIGHT.
              {result.sizedBy !== 'daily burn' && <> {SIZED_BY_WHY[result.sizedBy]} needs more: {fInt(result.nightUnbuffered)} NIGHT.</>}
            </div>
            <div className="sized-by">sized by: {result.sizedBy} + {bufferPct}% buffer</div>
            <div className="stats">
              <div className="stat usd">
                <div className="k">In dollars</div>
                <div className="v">{nightUsd > 0 ? `$${fmt(result.usdRecommended)}` : '—'}</div>
                <div className="price-controls">
                  <label className="usd-price">
                    <span>NIGHT price (USD)</span>
                    <Num value={nightUsd} onChange={setNightUsd} step={0.001} />
                  </label>
                  <button type="button" className="pill price-live" onClick={useLivePrice} disabled={priceBusy}>
                    {priceBusy ? 'Fetching…' : 'Use live price (CoinGecko)'}
                  </button>
                </div>
                <div className="s">{priceError ? <span className="price-error" role="status">{priceError}</span> : priceHint}. The NIGHT number doesn&rsquo;t depend on it.</div>
              </div>
              <Stat k="Average fee" v={`${fmt(result.avgFee, 3)} DUST`} s={`${fInt(result.txPerDay)} tx/day`} />
              <Stat k="DUST reservoir when full" v={`${fmt(result.reservoirDust)} DUST`} s={`${DUST_CAP_PER_NIGHT} DUST per NIGHT, fills in ${(TIME_TO_CAP_S / 86400).toFixed(1)} days`} />
              <Stat k="Runway if generation stopped" v={fHours(result.runwayDaysNoGeneration * 24)} s="spending the reservoir alone" />
            </div>
          </div>

          <section className="panel" style={{ marginTop: 18 }}>
            <h2>Peak hour</h2>
            <div className="stats" style={{ marginTop: 0 }}>
              <Stat k="Peak burn" v={`${fmt(result.peakBurnPerHour)} DUST/h`} s={`vs ${fmt(result.generationPerHour)} DUST/h generated`} />
              <Stat k="Reservoir covers the peak for" v={fHours(result.burstHoursCovered)} tone={result.burstHoursCovered < peakHours ? 'warn' : 'ok'}
                s={result.burstHoursCovered < peakHours ? `shorter than the ${peakHours} h peak` : 'longer than the peak'} />
              <Stat k={result.peakDayBusier ? 'Reservoir used by a peak day' : 'Reservoir used by a peak'} v={result.peakDrain > 0 ? `${fmt(result.peakDrain)} DUST` : '0'}
                s={result.peakDrain > 0 ? `${fmt(100 * result.peakDrain / result.reservoirDust, 1)}% of a full reservoir` : 'generation keeps up with the peak'} />
              <Stat k={result.peakDayBusier ? 'Refill after the peak day' : 'Refill after the peak'} v={result.noSurplus ? 'never' : result.refillHours > 0 ? fHours(result.refillHours) : '—'}
                tone={result.noSurplus || !result.refillBeforeNextPeak ? 'warn' : undefined}
                s={result.noSurplus ? 'generation doesn’t exceed off-peak burn' : result.refillHours > 0 ? `from off-peak generation; next ${result.peakDayBusier ? 'peak day' : 'peak'} in ${fHours(Math.max(result.refillGapHours, 0))}` : 'nothing to refill'} />
            </div>
            {result.noSurplus && (
              <p className="line warnline" role="status">Generation doesn&rsquo;t exceed burn, so there&rsquo;s no surplus to refill the reservoir after a peak. Add a safety buffer above 0%.</p>
            )}
            {!result.noSurplus && !result.refillBeforeNextPeak && (
              <p className="line warnline" role="status">The reservoir won&rsquo;t refill before the next peak.</p>
            )}
            {result.burstHoursCovered < peakHours && (
              <p className="line warnline" role="status">The reservoir runs out {fHours(peakHours - result.burstHoursCovered)} before the peak ends; hold the extra NIGHT above.</p>
            )}
            <Why summary="Why a full reservoir absorbs peaks">
              <p>DUST accrues up to a cap and stops there, so a sponsor that spends less than it generates is always full.{' '}
              <See to="dust-generation">How DUST generation works</See>.</p>
            </Why>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <h2>Wallets &amp; UTXOs</h2>
            <div className="stats" style={{ marginTop: 0 }}>
              <Stat k="Transactions in flight at peak" v={result.concurrent.toLocaleString('en-US')} s={`${fmt(peakTxPerHour / 3600, 3)} tx/s × ${inflightSeconds} s`} />
              <Stat k="Wallets" v={result.walletsNeeded.toLocaleString('en-US')} s={`${result.totalUtxos.toLocaleString('en-US')} NIGHT UTXOs in total, ${result.utxos} per wallet`} />
              <Stat k="NIGHT per UTXO" v={fInt(result.nightPerUtxo)} s={`${fInt(result.nightPerWallet)} per wallet`} />
              <Stat k="DUST per UTXO when full" v={`${fmt(result.utxoReservoirDust)} DUST`} tone={result.utxoTooSmall ? 'warn' : 'ok'}
                s={result.utxoTooSmall ? `below the largest fee, ${fmt(result.maxFee, 3)} DUST: UTXO too small` : `covers the largest fee, ${fmt(result.maxFee, 3)} DUST`} />
              <Stat k="Each UTXO over the peak" v={result.utxoPeakSpend > 0 ? `${fmt(result.utxoPeakSpend, 3)} DUST` : '—'} tone={result.utxoPeakAtRisk ? 'warn' : 'ok'}
                s={result.utxoPeakSpend > 0
                  ? `${fmt(result.utxoTurnsPerHour, 2)} tx/h for ${peakHours} h, against ${fmt(result.utxoPeakAvailable)} DUST (reservoir + ${fmt(result.utxoPeakRegen, 3)} regenerated)${result.utxoPeakAtRisk ? ': runs dry' : ''}`
                  : 'no peak load'} />
            </div>
            {result.utxoTooSmall && (
              <p className="line warnline" role="status">Each UTXO holds less than the largest fee in your mix ({fmt(result.maxFee, 3)} DUST) when full, so it can never pay for that transaction. Use fewer, larger UTXOs.</p>
            )}
            {!result.utxoTooSmall && result.utxoPeakAtRisk && (
              <p className="line warnline" role="status">Each UTXO runs dry during the peak. Add NIGHT, or spread it over more UTXOs.</p>
            )}
            <Why summary="Why UTXOs, not wallets">
              <p>Wallet SDK 2 books the DUST coin a transaction spends as soon as the transaction is built, and its transaction lifecycle
              service keeps it booked until a block spends the coin, the transaction&rsquo;s TTL passes, or it is reverted. So a wallet can have
              as many transactions in flight as it has DUST coins.</p>
              <p>One DUST coin per NIGHT UTXO, and per cNIGHT UTXO held on Cardano, is what the <a href={DOCS_DUST_UTXOS} target="_blank" rel="noreferrer">Midnight
              docs</a> state; this page doesn&rsquo;t measure it. The in-flight mechanics were measured with SDK {LOCAL.walletSdk} on a local devnet with
              native NIGHT ({fDate(LOCAL.measuredOn)}): {LOCAL.inflight.dustCoins} coins, {LOCAL.inflight.builtAndHeld} transactions built and held at once, the
              next refused{LOCAL.inflight.includedInOneBlock ? ', all landing in one block' : ''}. They have not yet been measured on mainnet with cNIGHT.</p>
              <p>Coin selection starts with the smallest DUST coin and adds the next smallest until the fee is covered, so a near-empty
              coin gets spent alongside a real one. Keep NIGHT UTXOs equal-sized and each above one fee. Each NIGHT UTXO must
              be <See to="holding-night">registered</See> before it generates DUST.</p>
            </Why>
          </section>
        </div>
      </div>

      <section className="panel" style={{ marginTop: 22 }}>
        <h2>Mainnet today</h2>
        <p className="today">
          Fees are live: {today.aboveFloor
            ? <>the block price is {today.price.toFixed(2)}, above its ledger-9 floor of {today.floor}</>
            : <>the block price is at its ledger-9 floor of {today.floor}</>}, and a typical contract call costs about {fmt(today.typicalCallDust, 2)} DUST.{' '}
          {today.settled
            ? <>{todayDim[0].toUpperCase() + todayDim.slice(1)} {PLURAL[today.dominant] ? 'are' : 'is'} the bottleneck, priced at {fmt(today.ratio, 0)}&times; the other resources (<See to="fee-factors">why</See>).</>
            : <>The resource prices are shifting; {todayDim} {PLURAL[today.dominant] ? 'are' : 'is'} the most expensive (<See to="fee-factors">why</See>).</>}{' '}
          NIGHT generates DUST only once it&rsquo;s <See to="holding-night">registered</See>.
        </p>
      </section>

      <details className="how" id="how-this-works" ref={howRef}>
        <summary><h2>How this works</h2></summary>

        <h3 id="fee-factors">Why fees follow the busiest resource</h3>
        <p>
          Each fee weights four resources: disk reads, compute, block space and state writes. Whichever one the network is filling is
          priced at {fmt(RATIO, 0)}&times; the others: the ledger raises every factor to at least <code>cost_dimension_min_ratio</code> ({PARAMS.costDimensionMinRatio})
          &times; the largest, then rescales all four to average 1. That is a ceiling: more of the same traffic raises only the price.
          So your fees move with everyone else&rsquo;s traffic, not just yours.{SWITCH_HISTORY ? <> {SWITCH_HISTORY}</> : null}
        </p>

        <h3 id="price-dynamics">How the price moves</h3>
        <p>
          After every block the price is multiplied by 1 + logit(fullness)/{A}: exactly 1 at 50% full, climbing geometrically above that
          and decaying below it until it reaches the floor. There is no ceiling.
        </p>
        <div className="scroll">
          <table className="plain">
            <thead><tr><th>Sustained fullness</th><th className="num">Per-block multiplier</th><th className="num">Price doubles in</th><th className="num">10&times; in</th></tr></thead>
            <tbody>
              {[0.55, 0.6, 0.75, 0.9, 0.99].map((u) => {
                const m = priceMultiplier(u, A);
                const b2 = blocksToMultiply(2, u, A), b10 = blocksToMultiply(10, u, A);
                return (
                  <tr key={u}>
                    <td>{(u * 100).toFixed(0)}%</td>
                    <td className="num">{m.toFixed(5)}</td>
                    <td className="num">{Math.round(b2)} blocks &middot; {fHours(b2 * BLOCK_TIME_S / 3600)}</td>
                    <td className="num">{Math.round(b10)} blocks &middot; {fHours(b10 * BLOCK_TIME_S / 3600)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <h3 id="dust-generation">DUST generation</h3>
        <p>
          One NIGHT backs {DUST_CAP_PER_NIGHT} DUST of capacity and generates {DUST_PER_NIGHT_PER_DAY.toFixed(4)} DUST a day; an empty reservoir fills
          in {(TIME_TO_CAP_S / 86400).toFixed(1)} days ({TIME_TO_CAP_S.toLocaleString('en-US')} s). Generation stops at the cap and resumes as soon as DUST is spent,
          so <em>NIGHT held &times; {DUST_PER_NIGHT_PER_DAY.toFixed(3)} is the most DUST you can burn per day forever</em>, and a full reservoir absorbs bursts above that.
        </p>
        {PARAMS.dust.generationDecayRate === DUSTGEN_CHECK.parameter.generationDecayRate && DUSTGEN_CHECK.verdict === 'matches' && (
          <p className="note" id="dust-generation-verified">
            <strong>Verified on mainnet {fDate(DUSTGEN_CHECK.lastSample)}.</strong> {DUSTGEN_CHECK.addresses.length} registered cNIGHT holders
            ({Math.min(...DUSTGEN_CHECK.addresses.map((a) => a.night)).toLocaleString('en-US', { maximumFractionDigits: 0 })}&ndash;{Math.max(...DUSTGEN_CHECK.addresses.map((a) => a.night)).toLocaleString('en-US', { maximumFractionDigits: 0 })} NIGHT,
            none at its cap, no cNIGHT moved) generated {DUSTGEN_CHECK.addresses[0].observedDustPerNightPerDay.toFixed(5)} DUST per NIGHT per day
            over {DUSTGEN_CHECK.addresses[0].spanHours} hours, read from the indexer: within {(Math.max(...DUSTGEN_CHECK.addresses.map((a) => Math.abs(a.vsParameter))) * 100).toFixed(3)}% of the parameter.
          </p>
        )}

        <h3 id="peak-day">Peaks and the peak day</h3>
        <p>
          Peaks are part of the daily total: the peak inputs only say how the day&rsquo;s transactions bunch up. One cycle runs from one peak to the next.
          By default the peak hours run at the peak rate and every other hour of the cycle carries the rest at one even rate. When activity stays high for
          the rest of the day around the peak, <em>transactions on a peak day</em> says so: that day carries what you enter, and the other days of the cycle
          what&rsquo;s left of the daily total.
        </p>
        <p>
          The holding is the largest of four amounts, plus the safety buffer: the equilibrium (generation matches the daily burn); enough to refill between
          peaks; a full reservoir that lasts the peak; and a full reservoir that lasts every stretch of the cycle, the whole peak day included, counting what
          it generates meanwhile. The line under the headline says which one sets the number. Peak transactions per hour sets only how many transactions
          are in flight at once.
        </p>

        <h3 id="time-in-flight">Time in flight</h3>
        <p>
          A transaction is in flight from the moment its DUST is spent until a block includes it: build, prove, submit, wait.
          Proving is the quick part, and it depends on the machine, not the network
          (median of {LOCAL.prove.unshieldedTransfer.n} runs on a local devnet, {LOCAL.machine.cpu}, proof server {LOCAL.machine.proofServer}, {fDate(LOCAL.measuredOn)}):
        </p>
        <div className="scroll">
          <table className="plain">
            <thead><tr><th>Transaction</th><th className="num">Proving, median</th><th className="num">p90</th></tr></thead>
            <tbody>
              {PROVE_ROWS.map(([label, m]) => (
                <tr key={label}><td>{label}</td><td className="num">{sec(m.medianMs)}</td><td className="num">{sec(m.p90Ms)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The rest is waiting for blocks, one every {BLOCK_TIME_S} s on mainnet.
          {PARAMS.inflightProxy && <> The default of {PARAMS.inflightProxy.p90S} s is the p90, over {PARAMS.inflightProxy.n.toLocaleString('en-US')} contract calls in mainnet
          blocks {PARAMS.inflightProxy.window[0].toLocaleString('en-US')}–{PARAMS.inflightProxy.window[1].toLocaleString('en-US')}, of the gap between a call&rsquo;s DUST-spend
          timestamp and the block that included it (median {PARAMS.inflightProxy.medianS} s). The weekly refresh recomputes it.
          It is an upper bound: the wallet dates a DUST spend at the last block it has synced, not at the moment it spends, so the gap also counts the
          wallet&rsquo;s sync lag ({Math.floor(LOCAL.ctime.lagBehindWallClockS[0])}&ndash;{Math.ceil(LOCAL.ctime.lagBehindWallClockS[1])} s behind the wall clock in the devnet runs). Real time in flight is lower.</>}
        </p>

        <h3 id="holding-night">Holding NIGHT</h3>
        <p>
          NIGHT generates DUST only once it is registered. cNIGHT on Cardano registers on Cardano. NIGHT held on Midnight needs
          a <code>registerNightUtxosForDustGeneration</code> transaction first. The cNIGHT to Midnight NIGHT bridge has shipped but is switched off until
          governance enables it.
        </p>

        <h3 id="shapes">The measured shapes</h3>
        <div className="scroll">
          <table className="plain">
            <thead><tr><th>Transaction</th><th>Source</th><th className="num">Bytes</th><th className="num">Written</th><th className="num">Fee at floor, this scenario</th><th className="num">Mainnet charged</th></tr></thead>
            <tbody>
              {PRESETS.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}</td>
                  <td className="muted">
                    {isMainnet(p) ? <>shape measured {shapeDate(p)}, priced today</> : sourceLabel(p)}
                    {isCarried(p) && <span className="tag tag-muted" title={carriedTitle(p)}>carried forward</span>}
                  </td>
                  <td className="num">{p.source.bytes.toLocaleString('en-US')}</td>
                  <td className="num">{p.source.bytesWritten.toLocaleString('en-US')}</td>
                  <td className="num">{fmt(feeDust(p.frac, FLOOR, FACTORS), 3)} DUST</td>
                  <td className="num muted">{isMainnet(p) ? `${fmt(Number(p.source.feeSpeck) / SPECKS_PER_DUST, 3)} DUST` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 id="formula">Fee formula and constants</h3>
        <p className="small">
          <code>fee = overall_price &times; ( max(f<sub>read</sub>&middot;read, f<sub>compute</sub>&middot;compute, f<sub>size</sub>&middot;size) + f<sub>write</sub>&middot;(written + churned) )</code>,
          each cost a fraction of its block limit ({(LIMITS.read_time / 1e12).toFixed(3)} s, {(LIMITS.compute_time / 1e12).toFixed(3)} s,{' '}
          {LIMITS.block_usage.toLocaleString('en-US')} B, {LIMITS.bytes_written.toLocaleString('en-US')} B, {LIMITS.bytes_churned.toLocaleString('en-US')} B),
          from <code>FeePrices::overall_cost</code> in the ledger-9 source. Since ledger 9.1.0.1 each segment&rsquo;s writes are netted
          against its own deletions, so a transcript in the fallible segment costs no more than the same transcript in the guaranteed one.
        </p>
        <p className="small">
          Factors (reads / compute / block space / state writes):{' '}
          {SCENARIOS.map((r, k) => (
            <span key={r.id}>{k > 0 && '; '}{DIM_LABEL[r.dominant]} short{r.current ? ' (current)' : ''}{' '}
              {r.factors.read.toFixed(4)} / {r.factors.compute.toFixed(4)} / {r.factors.block.toFixed(4)} / {r.factors.write.toFixed(4)}</span>
          ))}. Day median at block {PARAMS.height.toLocaleString('en-US')}:{' '}
          {PARAMS.liveFactors.read.toFixed(4)} / {PARAMS.liveFactors.compute.toFixed(4)} / {PARAMS.liveFactors.block.toFixed(4)} / {PARAMS.liveFactors.write.toFixed(4)}.
          Since the upgrade:{' '}
          {PARAMS.regimes.map((r, k) => (
            <span key={r.fromHeight}>{k > 0 && '; '}{DIM_LABEL[r.dominant]}{r.settled ? '' : ' (unsettled)'} {r.to ? fDayRange(r.from, r.to) : `since ${fDay(r.from)}`}</span>
          ))}. The compute cost already includes the ledger&rsquo;s validation, guaranteed and fallible factors
          ({PARAMS.costModelFactors.validation_factor} / {PARAMS.costModelFactors.guaranteed_factor} / {PARAMS.costModelFactors.fallible_factor}).
        </p>
      </details>

      <footer>
        {CALIBRATION}{' '}Parameters refresh daily and transaction shapes weekly, from mainnet. Governance can change any of these
        parameters. Ledger-level costs only; proving time and mempool ingest are not modeled.
        <p className="machine">
          Machine-readable: <a href="/sizing.md">sizing method (markdown)</a> · <a href="/llms.txt">llms.txt</a> ·{' '}
          <a href="/openapi.json">OpenAPI</a> ·{' '}
          <a href={MCP_README}>MCP server</a> (<code>/mcp</code>) ·{' '}
          <a href="/params.json">params.json</a> · <a href="/presets.json">presets.json</a> ·{' '}
          <a href={`/api/estimate?${apiQuery}`}>estimate API (these inputs)</a>
        </p>
      </footer>
    </div>
  );
}
