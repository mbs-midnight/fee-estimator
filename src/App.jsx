import { useEffect, useMemo, useState } from 'react';
import presetsData from './presets.json';
import PARAMS from './params.json';
import { HEARTBEAT_URL, banner as bannerFor, dataAsOf } from './status.js';
import {
  budget, feeDust, feeAnatomy, priceMultiplier, blocksToMultiply,
  DUST_CAP_PER_NIGHT, DUST_PER_NIGHT_PER_DAY, TIME_TO_CAP_S, SPECKS_PER_DUST, BLOCK_TIME_S,
} from './model.js';

const PRESETS = presetsData.presets;
const FLOOR = PARAMS.minBlockPrice;
const A = PARAMS.priceAdjustmentA;
const SCENARIOS = PARAMS.scenarios; // [current, ...what-ifs], built by scripts/refresh/build_params.mjs
const CURRENT = SCENARIOS.find((s) => s.current);
const LIMITS = PARAMS.blockLimits;
const RATIO = 1 / PARAMS.costDimensionMinRatio;
const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
const DIM_LABEL = { read: 'disk reads', compute: 'compute', block: 'block space', write: 'state writes' };
const PLURAL = { read: true, write: true };
// Switches between settled regimes since the upgrade.
const SWITCHES = Math.max(0, PARAMS.regimes.filter((r) => r.settled).length - 1);
const timesWord = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const fDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fDayRange = (a, b) => {
  const [da, ma] = fDay(a).split(' '), [db, mb] = fDay(b).split(' ');
  return ma === mb ? `${da}–${db} ${mb}` : `${fDay(a)} – ${fDay(b)}`;
};
const fDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fAgo = (iso) => {
  const h = (Date.now() - Date.parse(iso)) / 3600000;
  return h < 1 ? 'under an hour ago' : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
};
const REGIME_STATEMENT = `price ${PARAMS.priceAboveFloor ? `${PARAMS.overallPrice.toFixed(3)} (day median), above` : 'at'} min_block_price; `
  + (CURRENT.settled ? `factors at the cost_dimension_min_ratio clamp, ${DIM_LABEL[CURRENT.dominant]} dominant` : `factors unsettled, ${DIM_LABEL[CURRENT.dominant]} highest`);
const isMainnet = (p) => p.source.net === 'mainnet';
// The resource a source transaction was charged under: the dominant factor of
// its parent block's prices.
const sourceDominant = (p) => {
  const f = p.source.factors;
  return f ? Object.keys(f).reduce((a, b) => (f[a] >= f[b] ? a : b)) : null;
};
const isCarried = (p) => p.status?.state === 'carried';
// Every preset's fee is computed at today's parameters; only its shape (the
// five cost fractions) comes from the source transaction.
const shapeDate = (p) => (p.source.time ? fDay(p.source.time) : `block ${p.source.height.toLocaleString('en-US')}`);
const sourceLabel = (p) => (isMainnet(p)
  ? `shape measured ${shapeDate(p)} (mainnet #${p.source.height.toLocaleString('en-US')}), priced today${isCarried(p) ? '; carried forward' : ''}`
  : `built on ${p.source.net}, priced at mainnet parameters`);
const carriedTitle = (p) => `Fewer than ${p.refresh?.minCount ?? 50} transactions of this family in the latest weekly window, so its shape is kept from ${shapeDate(p)}. The fee is still computed at today's parameters.`;

const PRICE_SCENARIOS = [
  ...(PARAMS.priceAboveFloor ? [{ id: 'live', label: `Live (${PARAMS.overallPrice.toFixed(2)})`, mult: PARAMS.overallPrice / PARAMS.minBlockPrice,
    desc: `Mainnet's median overall_price over the last day, above the ${PARAMS.minBlockPrice} floor.` }] : []),
  { id: 'floor', label: `Floor (${PARAMS.minBlockPrice})`, mult: 1, desc: `The ledger-9 minimum block price, min_block_price. ${PARAMS.priceAboveFloor ? `Mainnet is above it today (median ${PARAMS.overallPrice.toFixed(2)})` : 'Mainnet\'s median price over the last day was at it'}, and the price rests here whenever blocks stay under 50% full.` },
  { id: 'x2', label: '2×', mult: 2, desc: 'Sustained blocks above half full push the price up geometrically. 2× takes about 6 minutes at 75% fullness.' },
  { id: 'x5', label: '5×', mult: 5, desc: 'About 15 minutes at 75% fullness, or 35 minutes at 60%.' },
  { id: 'x10', label: '10×', mult: 10, desc: 'About 21 minutes at 75% fullness. The price has no ceiling; it falls back at the same rate once blocks drop under 50%.' },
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
const fInt = (n) => (Number.isFinite(n) ? Math.ceil(n).toLocaleString('en-US') : '∞');
const fHours = (h) => {
  if (!Number.isFinite(h)) return 'indefinitely';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
};

function Field({ label, help, children }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {help && <div className="help">{help}</div>}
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

export default function App() {
  const [rows, setRows] = useState([
    { key: 1, presetId: 'call_typical', txPerDay: 1000 },
    { key: 2, presetId: 'transfer_guaranteed', txPerDay: 200 },
  ]);
  const [scenario, setScenario] = useState(PARAMS.priceAboveFloor ? 'live' : 'floor');
  const [heartbeat, setHeartbeat] = useState(undefined); // undefined: loading; null: unavailable
  useEffect(() => {
    let live = true;
    fetch(HEARTBEAT_URL, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((h) => { if (live) setHeartbeat(h); });
    return () => { live = false; };
  }, []);
  const asOf = dataAsOf(heartbeat, PARAMS);
  const notice = bannerFor(heartbeat, PARAMS);
  const stamp = <>Ledger 9 &middot; data as of {fDate(asOf.time)} &middot; block {asOf.height.toLocaleString('en-US')} &middot; refreshed daily
    {heartbeat === undefined ? ' · checking…' : heartbeat === null ? ' · freshness check unavailable' : ` · last checked ${fAgo(heartbeat.checkedAt)}`}
    &middot; {REGIME_STATEMENT}</>;
  const [customMult, setCustomMult] = useState(1);
  const [fullness, setFullness] = useState(75);
  const [fullMinutes, setFullMinutes] = useState(20);
  const [bufferPct, setBufferPct] = useState(25);
  const [nightUsd, setNightUsd] = useState(0.02);
  const [peakTxPerHour, setPeakTxPerHour] = useState(300);
  const [peakHours, setPeakHours] = useState(2);
  const [inflightSeconds, setInflightSeconds] = useState(30);
  const [utxosPerWallet, setUtxosPerWallet] = useState(10);
  const [anatomyId, setAnatomyId] = useState('call_typical');
  const [regimeId, setRegimeId] = useState(CURRENT.id);
  const regime = SCENARIOS.find((r) => r.id === regimeId);
  const FACTORS = regime.factors;

  const fullnessBlocks = Math.max(fullMinutes, 0) * 60 / BLOCK_TIME_S;
  const fullnessMult = Math.max(Math.pow(priceMultiplier(fullness / 100, A), fullnessBlocks), 1); // the floor holds below 50%
  const mult = scenario === 'custom' ? Math.max(customMult, 0)
    : scenario === 'fullness' ? fullnessMult
    : PRICE_SCENARIOS.find((s) => s.id === scenario).mult;
  const recoveryMinutes = fullnessMult > 1 ? blocksToMultiply(1 / fullnessMult, 1 - fullness / 100, A) * BLOCK_TIME_S / 60 : 0;
  const price = FLOOR * mult;

  const result = useMemo(() => budget({
    rows: rows.map((r) => ({ ...r, frac: byId[r.presetId].frac, recipients: byId[r.presetId].recipients })),
    price, factors: FACTORS, bufferPct, nightUsd, peakTxPerHour, peakHours, inflightSeconds, utxosPerWallet,
  }), [rows, price, FACTORS, bufferPct, nightUsd, peakTxPerHour, peakHours, inflightSeconds, utxosPerWallet]);

  const anatomyPreset = byId[anatomyId];
  const anatomy = feeAnatomy(anatomyPreset.frac, price, FACTORS);
  const deficit = result.surplusPerDay < 0;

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
          with the ledger&rsquo;s own formula from the measured cost of a real mainnet transaction, not a rule of thumb.
        </p>
        <p className="stamp">{stamp}</p>
        {notice && <div className={`banner banner-${notice.kind}`} role="status">{notice.text}</div>}
      </header>

      <div className="grid">
        <div>
          <section className="panel">
            <h2>Transaction mix</h2>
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
            <button className="add" onClick={add}>+ add a shape</button>
            <p className="muted" style={{ marginTop: 10 }}>{byId[rows[rows.length - 1].presetId].note}</p>
          </section>

          <section className="panel">
            <h2>Price scenario</h2>
            <div className="pills" role="group">
              {PRICE_SCENARIOS.map((s) => (
                <button key={s.id} className="pill" aria-pressed={scenario === s.id} onClick={() => setScenario(s.id)}>{s.label}</button>
              ))}
              <button className="pill" aria-pressed={scenario === 'fullness'} onClick={() => setScenario('fullness')}>fullness + duration</button>
              <button className="pill" aria-pressed={scenario === 'custom'} onClick={() => setScenario('custom')}>custom</button>
            </div>
            {scenario === 'fullness' ? (
              <div style={{ marginTop: 10 }}>
                <div className="two">
                  <Field label="Sustained block fullness (%)" help="Below 50% the price only decays, so the floor holds and the multiple is 1.">
                    <Num value={fullness} onChange={setFullness} min={1} max={99} step={1} />
                  </Field>
                  <Field label="For how long (minutes)" help={`${Math.round(fullnessBlocks)} blocks at ${BLOCK_TIME_S} s.`}>
                    <Num value={fullMinutes} onChange={setFullMinutes} step={5} />
                  </Field>
                </div>
                <p className="muted">
                  Each block multiplies the price by {priceMultiplier(fullness / 100, A).toFixed(5)}
                  {fullness > 50 ? (
                    <> &rarr; after {Math.round(fullnessBlocks)} blocks the price is <b>{fmt(fullnessMult, 2)}&times;</b> the floor.
                    Once blocks fall back to {100 - fullness}% full it takes about {fmt(recoveryMinutes, 0)} minutes to return to the floor.</>
                  ) : fullness === 50 ? (
                    <> &mdash; exactly neutral. 50% is the controller&rsquo;s target, so the price does not move.</>
                  ) : (
                    <> &mdash; below 1, so the price decays. It is already at the floor and cannot go lower.</>
                  )}
                </p>
              </div>
            ) : scenario === 'custom' ? (
              <div style={{ maxWidth: 200, marginTop: 10 }}>
                <Field label="Multiple of the floor price"><Num value={customMult} onChange={setCustomMult} step={0.5} min={0} /></Field>
              </div>
            ) : (
              <p className="muted" style={{ marginTop: 8 }}>{PRICE_SCENARIOS.find((s) => s.id === scenario).desc}</p>
            )}
            <p className="small" style={{ marginTop: 6 }}>
              <code>overall_price</code> = {fmt(price, 2)}. Fees scale linearly with it.
            </p>
            <p className="muted">
              The 2&times; to 10&times; scenarios scale the price only. The factors are already at their {fmt(RATIO, 0)}&times; limit,
              so more of the same traffic raises only the price. Fees move beyond these scenarios only if the network starts filling a
              different resource; see the scenario below.
            </p>
            <h3>Which resource is the network short on?</h3>
            <div className="pills scenario" role="group" aria-label="Which resource is the network short on?">
              {SCENARIOS.map((r) => (
                <button key={r.id} className="pill" aria-pressed={regimeId === r.id} onClick={() => setRegimeId(r.id)}>
                  {r.current ? (
                    <>Current: {DIM_LABEL[r.dominant]} <span className="tag">live</span>{!r.settled && <span className="tag tag-warn">unsettled</span>}
                      {r.since && <span className="pill-note">since {fDay(r.since)}</span>}</>
                  ) : (
                    <>What if {DIM_LABEL[r.dominant]} {PLURAL[r.dominant] ? 'are' : 'is'} the bottleneck?
                      {r.periods?.length > 0 && <span className="pill-note">as on mainnet {r.periods.map((x) => (x.to ? fDayRange(x.from, x.to) : `since ${fDay(x.from)}`)).join(', ')}</span>}</>
                  )}
                </button>
              ))}
            </div>
            <p className="muted" style={{ marginTop: 8 }}>
              Each fee weights four resources. Whichever one the network is filling is priced at {fmt(RATIO, 0)}&times; the
              others, so your fees move with everyone else&rsquo;s traffic, not just yours.{' '}
              {SWITCHES > 0 ? <>Mainnet has switched {timesWord(SWITCHES)} already. </> : null}
              Traffic heavy in another resource could switch it again; the other options price each of those cases.
              {!CURRENT.settled && <> The factors are moving right now, so &ldquo;current&rdquo; uses the last day&rsquo;s median live factors.</>}
            </p>
            <p className="muted">
              The price is for one <em>full block</em>, not a minimum per transaction. A transaction pays for the fraction of a
              block it consumes. {regime.current ? 'Right now' : 'In this scenario'} {DIM_LABEL[regime.dominant]} cost{PLURAL[regime.dominant] ? '' : 's'} {fmt(regime.factors[regime.dominant] / Math.min(...Object.values(regime.factors)), 1)}&times; the cheapest
              resources, so a full block of {DIM_LABEL[regime.dominant]} costs about {fmt(price * FACTORS[regime.dominant], 1)} DUST.
              {byId.deploy && <> A contract deployment that writes {(byId.deploy.frac.bytes_written * 100).toFixed(0)}% of the block&rsquo;s write
              budget costs {fmt(feeDust(byId.deploy.frac, price, FACTORS), 2)} DUST.</>}
            </p>
          </section>

          <section className="panel">
            <h2>Peak load &amp; buffer</h2>
            <div className="two">
              <Field label="Safety buffer (%)" help="Extra NIGHT above the exact equilibrium."><Num value={bufferPct} onChange={setBufferPct} step={5} /></Field>
              <Field label="NIGHT price (USD)" help="Only used for the dollar figures."><Num value={nightUsd} onChange={setNightUsd} step={0.01} /></Field>
              <Field label="Peak transactions per hour" help="The busiest hour you expect to sponsor."><Num value={peakTxPerHour} onChange={setPeakTxPerHour} step={50} /></Field>
              <Field label="Peak lasts (hours)"><Num value={peakHours} onChange={setPeakHours} step={0.5} /></Field>
              <Field label="Seconds per transaction in flight" help="Prove + submit + confirm. Measured on stagenet in September 2026, before proof server 9.0: unshielded transfers proved in 1–5 s, contract calls took longer, a 70 KB shielded transfer took 84 s."><Num value={inflightSeconds} onChange={setInflightSeconds} step={5} /></Field>
              <Field label="NIGHT UTXOs per wallet" help="Each NIGHT UTXO backs one DUST UTXO and can have one transaction in flight. Keep them equal-sized."><Num value={utxosPerWallet} onChange={setUtxosPerWallet} min={1} step={1} /></Field>
            </div>
          </section>

          <section className="panel">
            <h2>Where the fee comes from</h2>
            <Field label="Shape">
              <select value={anatomyId} onChange={(e) => setAnatomyId(e.target.value)}>
                {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Field>
            <p className="small">
              {anatomyPreset.note} Source: {sourceLabel(anatomyPreset)},{' '}
              {anatomyPreset.source.bytes.toLocaleString('en-US')} B, {anatomyPreset.source.bytesWritten.toLocaleString('en-US')} B written.
            </p>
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
              <p className="muted" style={{ marginTop: 8 }}>
                Bars are the share of each block limit, drawn at 4&times; scale. Of the three time and size dimensions only the largest
                (<code>{anatomy.utilDim}</code>) is charged; the other two are shown faded. Writes and churn are always added.
              </p>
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
          </section>
        </div>

        <div className="sticky">
          <div className={'hero' + (deficit ? ' deficit' : '')}>
            <div className="label">Hold this much NIGHT</div>
            <div className="big">{fInt(result.nightRecommended)}<small>NIGHT</small></div>
            <div className="sub">
              Generates {fmt(result.dailyGeneration)} DUST/day against a burn of {fmt(result.dailyBurn)} DUST/day
              &mdash; {result.surplusPerDay >= 0 ? 'a surplus of ' : 'a deficit of '}{fmt(Math.abs(result.surplusPerDay))} DUST/day.
              Exact equilibrium is {fInt(result.nightEquilibrium)} NIGHT; the rest is your {bufferPct}% buffer.
            </div>
            <div className="stats">
              <Stat k="At $" v={nightUsd > 0 ? `$${fmt(result.usdRecommended)}` : '—'} s={`at $${nightUsd} per NIGHT`} />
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
              <Stat k="Extra NIGHT so the reservoir covers it" v={result.nightForPeak > result.nightRecommended ? fInt(result.nightForPeak - result.nightRecommended) : '0'}
                s={result.nightForPeak > 0 ? `${fInt(result.nightForPeak)} NIGHT of reservoir needed for the peak` : 'generation alone keeps up'} />
              <Stat k="Refill after the peak" v={result.refillHours > 0 ? fHours(result.refillHours) : '—'} s="from your daily surplus" />
            </div>
            <p className="muted" style={{ marginTop: 10 }}>
              A full reservoir holds {DUST_CAP_PER_NIGHT} DUST per NIGHT and generates {DUST_PER_NIGHT_PER_DAY.toFixed(3)} DUST per NIGHT per day.
              DUST stops accruing at the cap, so a sponsor that spends less than it generates is always full and can absorb a burst.
            </p>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <h2>Wallets &amp; UTXOs</h2>
            <div className="stats" style={{ marginTop: 0 }}>
              <Stat k="Transactions in flight at peak" v={result.concurrent.toLocaleString('en-US')} s={`${fmt(peakTxPerHour / 3600, 3)} tx/s × ${inflightSeconds} s`} />
              <Stat k="Wallets" v={result.walletsNeeded.toLocaleString('en-US')} s={`${result.totalUtxos.toLocaleString('en-US')} NIGHT UTXOs in total, ${result.utxos} per wallet`} />
              <Stat k="NIGHT per UTXO" v={fInt(result.nightPerUtxo)} s={`${fInt(result.nightPerWallet)} per wallet`} />
              <Stat k="DUST per UTXO when full" v={`${fmt(result.utxoReservoirDust)} DUST`} tone={result.utxoTooSmall ? 'warn' : 'ok'}
                s={result.utxoTooSmall ? `below the ${fmt(result.avgFee, 3)} DUST average fee: UTXO too small` : `covers the ${fmt(result.avgFee, 3)} DUST average fee`} />
              <Stat k="Each UTXO over the peak" v={result.utxoPeakSpend > 0 ? `${fmt(result.utxoPeakSpend, 3)} DUST` : '—'} tone={result.utxoPeakAtRisk ? 'warn' : 'ok'}
                s={result.utxoPeakSpend > 0
                  ? `${fmt(result.utxoTurnsPerHour, 2)} tx/h for ${peakHours} h, against ${fmt(result.utxoPeakAvailable)} DUST (reservoir + ${fmt(result.utxoPeakRegen, 3)} regenerated)${result.utxoPeakAtRisk ? ': runs dry' : ''}`
                  : 'no peak load'} />
            </div>
            <p className="muted" style={{ marginTop: 10 }}>
              The wallet SDK tracks pending DUST per DUST UTXO, and every NIGHT UTXO backs exactly one DUST UTXO, so a wallet can have as
              many transactions in flight as it has NIGHT UTXOs. Verified on stagenet with Wallet SDK 1.x: a wallet with 6 DUST coins
              pre-proved 6 transactions before submitting any. Not yet re-verified on Wallet SDK 2, which mainnet requires. Each UTXO pays
              fees only from its own DUST, so split the holding into equal UTXOs that each hold more than one fee. The balancer picks the
              smallest coin first and drains tiny coins into whatever it builds, so avoid leaving crumbs.
              {byId.dust_registration
                ? <> Registering NIGHT held on Midnight for DUST generation is a one-time {fmt(feeDust(byId.dust_registration.frac, price, FACTORS), 3)} DUST
                  transaction per batch of UTXOs ({sourceLabel(byId.dust_registration)}).</>
                : <> Registering NIGHT held on Midnight for DUST generation is a one-time transaction; its fee isn&rsquo;t measured yet.</>}
            </p>
          </section>
        </div>
      </div>

      <section className="panel" style={{ marginTop: 22 }}>
        <h2>Mainnet today</h2>
        <p>
          Mainnet has run ledger 9 since 6 November 2026 (block 3,346,139). Ledger 9 floors the block price at
          <code>min_block_price</code> = {FLOOR}. {PARAMS.priceAboveFloor
            ? <>Over the last day mainnet&rsquo;s median price was {PARAMS.overallPrice.toFixed(2)}, above the floor</>
            : <>Over the last day mainnet&rsquo;s median price was at the floor</>}, so sponsoring fees costs real DUST: a
          typical contract call is about {fmt(feeDust(byId.call_typical.frac, PARAMS.overallPrice, CURRENT.factors), 2)} DUST. Every preset above is a
          real mainnet transaction, and the fee this page computes for it matches what mainnet charged to within 0.0001%, at the
          parameters of the block it landed in.
        </p>
        <p>
          The per-dimension factors are not fixed. They sit at the <code>cost_dimension_min_ratio</code> clamp: whichever dimension the
          network is filling is priced at {fmt(RATIO, 0)}&times; the others. Since the upgrade:{' '}
          {PARAMS.regimes.map((r, k) => (
            <span key={r.fromHeight}>{k > 0 && '; '}{DIM_LABEL[r.dominant]}{r.settled ? '' : ' (unsettled)'} {r.to ? fDayRange(r.from, r.to) : `since ${fDay(r.from)}`}</span>
          ))}. The &ldquo;Which resource is the network short on?&rdquo; choice above prices each resource.
        </p>
        <p>
          <b>Holding NIGHT for DUST.</b> NIGHT generates DUST only once it is registered. cNIGHT on Cardano registers on Cardano. NIGHT
          held on Midnight needs a <code>registerNightUtxosForDustGeneration</code> transaction first. The cNIGHT to Midnight NIGHT bridge
          has shipped but is switched off until governance enables it.
        </p>
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <h2>How the price moves</h2>
        <p>
          After every block the price is multiplied by 1 + logit(fullness)/{A}. Exactly 1 at 50% full; above that the price
          climbs geometrically, below it the price decays until it hits the floor. There is no ceiling. The buffer and the
          price scenario above are how you plan for this.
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
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <h2>The shapes, measured</h2>
        <div className="scroll">
          <table className="plain">
            <thead><tr><th>Transaction</th><th>Source</th><th className="num">Bytes</th><th className="num">Written</th><th className="num">Fee at floor, this regime</th><th className="num">Mainnet charged</th></tr></thead>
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
        <details style={{ marginTop: 12 }}>
          <summary>Fee formula and constants</summary>
          <p className="small" style={{ marginTop: 8 }}>
            <code>fee = overall_price &times; ( max(f<sub>read</sub>&middot;read, f<sub>compute</sub>&middot;compute, f<sub>size</sub>&middot;size) + f<sub>write</sub>&middot;(written + churned) )</code>,
            with each cost expressed as a fraction of its block limit ({(LIMITS.read_time / 1e12).toFixed(3)} s, {(LIMITS.compute_time / 1e12).toFixed(3)} s,{' '}
            {LIMITS.block_usage.toLocaleString('en-US')} B, {LIMITS.bytes_written.toLocaleString('en-US')} B, {LIMITS.bytes_churned.toLocaleString('en-US')} B),
            from <code>FeePrices::overall_cost</code> in the ledger-9 source. Since ledger 9.1.0.1 each segment&rsquo;s writes are netted
            against its own deletions before the costs are summed, so a transcript in the fallible segment no longer costs more than the same
            transcript in the guaranteed one.
          </p>
          <p className="small">
            Factors (reads / compute / block space / state writes), clamped at <code>cost_dimension_min_ratio</code> = {PARAMS.costDimensionMinRatio} and
            normalized to average 1:{' '}
            {SCENARIOS.map((r, k) => (
              <span key={r.id}>{k > 0 && '; '}{DIM_LABEL[r.dominant]} short{r.current ? ' (current)' : ''}{' '}
                {r.factors.read.toFixed(4)} / {r.factors.compute.toFixed(4)} / {r.factors.block.toFixed(4)} / {r.factors.write.toFixed(4)}</span>
            ))}. Day median at block {PARAMS.height.toLocaleString('en-US')}:{' '}
            {PARAMS.liveFactors.read.toFixed(4)} / {PARAMS.liveFactors.compute.toFixed(4)} / {PARAMS.liveFactors.block.toFixed(4)} / {PARAMS.liveFactors.write.toFixed(4)}.
            The compute cost already includes the ledger&rsquo;s validation, guaranteed and fallible factors
            ({PARAMS.costModelFactors.validation_factor} / {PARAMS.costModelFactors.guaranteed_factor} / {PARAMS.costModelFactors.fallible_factor}).
          </p>
          <p className="small">
            DUST: 1 NIGHT backs {DUST_CAP_PER_NIGHT} DUST of capacity and generates 8,267 SPECK per STAR per second, which is {DUST_PER_NIGHT_PER_DAY.toFixed(4)} DUST
            per NIGHT per day; an empty reservoir fills in {TIME_TO_CAP_S.toLocaleString('en-US')} s ({(TIME_TO_CAP_S / 86400).toFixed(1)} days). Generation stops at the cap and
            resumes as soon as DUST is spent, so <em>NIGHT held &times; {DUST_PER_NIGHT_PER_DAY.toFixed(3)} = the most DUST you can burn per day forever.</em>
          </p>
        </details>
      </section>

      <footer>
        <p className="stamp">{stamp}</p>
        Calibrated on {presetsData.counts.mainnet.toLocaleString('en-US')} ledger-9 mainnet transactions (blocks{' '}
        {presetsData.counts.range[0].toLocaleString('en-US')}&ndash;{presetsData.counts.range[1].toLocaleString('en-US')}), each costed with
        <code>Transaction.cost(params)</code> at its parent block&rsquo;s parameters and compared with the fee it was charged. Regenerate with
        {' '}<code>npm run scan</code>, <code>npm run analyze</code>, <code>npm run presets</code>. Governance can change any of these parameters.
        Ledger-level costs only; proving time and mempool ingest are not modeled.
      </footer>
    </div>
  );
}
