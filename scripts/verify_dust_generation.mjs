// verify_dust_generation.mjs -- check mainnet's DUST generation rate for free,
// by watching real registered cNIGHT holders' DUST capacity grow.
//
//   discover   recent cNIGHT registrations from Cardano (Koios, keyless): the
//              mainnet mapping validator from midnight-node res/mainnet/cnight-config.json.
//              Each registration datum is Constr0[Constr0[stake key hash], dust address];
//              the stake key hash becomes a stake1... reward address. One indexer
//              request then picks 3-5 registered addresses with NIGHT and enough
//              headroom below maxCapacity to keep generating for the whole run.
//   sample     dustGenerationStatus for those addresses every hour (one batched
//              indexer request each) for 24 h from the first sample. Appends each sample to
//              data/scan/dustgen/samples.jsonl as it is taken; rerun to resume after a stop.
//   report     per address: slope of currentCapacity over time / nightBalance, in SPECK
//              per STAR per second and DUST per NIGHT per day, against the parameter
//              (generation_decay_rate, 0.7143 DUST/NIGHT/day). Drops addresses whose
//              cNIGHT UTXOs changed on Cardano (Koios, keyless), that reached maxCapacity,
//              or whose nightBalance changed. Fewer than 3 survivors: inconclusive.
//
// Usage: node --env-file=.env.mainnet scripts/verify_dust_generation.mjs discover|sample|report
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, stats as indexerStats } from './lib/chain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DIR = process.env.DUSTGEN_DIR ?? join(here, '..', 'data', 'scan', 'dustgen');
mkdirSync(DIR, { recursive: true });
const MAPPING_VALIDATOR = 'addr1w9e7ft4rrdd4rkdseguxr9hudfxyytm5ckh2qy0yhz7lfeg9lvhq7';
const KOIOS = 'https://api.koios.rest/api/v1';
const SAMPLES = Number(process.env.SAMPLES ?? 25), EVERY_MS = Number(process.env.EVERY_MS ?? 3_600_000);
const RUN_HOURS = (SAMPLES - 1) * EVERY_MS / 3_600_000;

// ---- bech32 (BIP-173), for stake1... addresses ------------------------------------
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const polymod = (values) => {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const b = chk >> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= G[i]; }
  return chk;
};
const hrpExpand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
const convertBits = (data, from, to) => {
  let acc = 0, bits = 0; const out = [], maxv = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); } }
  if (bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
};
export const bech32 = (hrp, bytes) => {
  const data = convertBits(bytes, 8, 5);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join('')}`;
};
const stakeAddress = (keyHashHex) => bech32('stake', [0xe1, ...Buffer.from(keyHashHex, 'hex')]);

const koios = async (path, body) => {
  const r = await fetch(`${KOIOS}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`koios ${path}: HTTP ${r.status}`);
  return r.json();
};
const STATUS_Q = (addrs) => `{ dustGenerationStatus(cardanoRewardAddresses: [${addrs.map((a) => `"${a}"`).join(',')}]) { cardanoRewardAddress registered nightBalance generationRate maxCapacity currentCapacity } }`;

async function discover() {
  const tip = (await (await fetch(`${KOIOS}/tip`)).json())[0];
  const txs = await koios('address_txs', { _addresses: [MAPPING_VALIDATOR], _after_block_height: tip.block_height - 50_000 });
  const info = await koios('tx_info', { _tx_hashes: txs.slice(0, 60).map((t) => t.tx_hash), _inputs: false, _metadata: false, _assets: false, _withdrawals: false, _certs: false, _scripts: true, _bytecode: false });
  const candidates = new Set();
  for (const tx of info) for (const o of tx.outputs ?? []) {
    const v = o.payment_addr?.bech32 === MAPPING_VALIDATOR ? o.inline_datum?.value : null;
    const cred = v?.fields?.[0];
    if (cred?.constructor === 0 && cred.fields?.[0]?.bytes?.length === 56) candidates.add(stakeAddress(cred.fields[0].bytes));
  }
  const list = [...candidates];
  // The indexer allows at most 10 reward addresses per query.
  const status = [];
  for (let i = 0; i < list.length; i += 10) status.push(...(await gql(STATUS_Q(list.slice(i, i + 10)))).dustGenerationStatus);
  const eligible = status.filter((s) => s.registered && BigInt(s.nightBalance) > 0n)
    .map((s) => ({ ...s, headroomS: Number((BigInt(s.maxCapacity) - BigInt(s.currentCapacity)) / (BigInt(s.generationRate) || 1n)) }))
    .filter((s) => s.headroomS > RUN_HOURS * 3600 * 1.2)
    .sort((a, b) => Number(BigInt(b.nightBalance) - BigInt(a.nightBalance)));
  const picked = eligible.slice(0, 5).map((s) => s.cardanoRewardAddress);
  const out = { at: new Date().toISOString(), validator: MAPPING_VALIDATOR, registrationsRead: info.length, candidates: list.length, statusReturned: status.length,
    registered: status.filter((s) => s.registered).length, eligible: eligible.length, picked, indexerRequests: indexerStats.requests, koiosRequests: 3 };
  writeFileSync(join(DIR, 'picked.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

// Resumable: every sample is appended to samples.jsonl as it is taken. On restart the
// sampler reads what is there and keeps going until RUN_HOURS after the first sample;
// a sample is due EVERY_MS after the last one (at once if that is already past). The
// indexer request count carries over between runs. Never delete samples.jsonl to resume.
const readSamples = () => (existsSync(join(DIR, 'samples.jsonl'))
  ? readFileSync(join(DIR, 'samples.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function sample() {
  const { picked } = JSON.parse(readFileSync(join(DIR, 'picked.json'), 'utf8'));
  if (!picked?.length) throw new Error('no addresses picked; run discover first');
  // One sampler at a time: a lock holding the pid; a stale lock (dead pid) is taken over.
  const lock = join(DIR, 'sampler.lock');
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch {}
    if (alive && pid !== process.pid) { console.error(`another sampler is running (pid ${pid}); not starting a second one`); process.exit(1); }
  }
  writeFileSync(lock, String(process.pid));
  const release = () => { try { if (Number(readFileSync(lock, 'utf8')) === process.pid) unlinkSync(lock); } catch {} };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
  const saved = readSamples();
  const baseRequests = saved.at(-1)?.requests ?? 0;
  const firstAt = saved.length ? Date.parse(saved[0].at) : null;
  const deadline = () => (firstAt ?? Date.now()) + RUN_HOURS * 3_600_000;
  let last = saved.length ? Date.parse(saved.at(-1).at) : null;
  let i = saved.length;
  if (saved.length) console.log(`${new Date().toISOString()} resuming: ${saved.length} saved samples, first ${saved[0].at}, last ${saved.at(-1).at}, window ends ${new Date(deadline()).toISOString()}`);
  if (last != null && last >= deadline()) { console.log('window already complete; nothing to do'); return; }
  for (;;) {
    if (last != null) {
      const wait = last + EVERY_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    const at = new Date();
    let rows = null, error = null;
    try { rows = (await gql(STATUS_Q(picked))).dustGenerationStatus; } catch (e) { error = String(e?.message ?? e).slice(0, 200); }
    const requests = baseRequests + indexerStats.requests;
    appendFileSync(join(DIR, 'samples.jsonl'), JSON.stringify({ i, at: at.toISOString(), rows, error, requests }) + '\n');
    console.log(`${at.toISOString()} sample ${i + 1}${error ? ' ERROR ' + error : ''} (indexer requests ${requests} in total)`);
    last = at.getTime(); i++;
    if (last >= deadline()) break;
  }
}

// Cardano side: did any of this stake key's cNIGHT UTXOs change (spent, split or added)
// during the window? Any transaction touching the account that has cNIGHT in an input or
// output at this stake key counts. The lookback starts LOOKBACK_H before the first sample,
// because Midnight sees Cardano with a delay.
const CNIGHT_POLICY = '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa'; // midnight-node res/mainnet/cnight-config.json
const LOOKBACK_H = Number(process.env.LOOKBACK_H ?? 6);
let koiosRequests = 0;
const koiosGet = async (path) => {
  koiosRequests++;
  const r = await fetch(`${KOIOS}/${path}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`koios ${path.split('?')[0]}: HTTP ${r.status}`);
  return r.json();
};
const koiosPost = async (path, body) => { koiosRequests++; return koios(path, body); };
async function cnightChanges(stakeAddr, fromHeight, toTime) {
  const txs = (await koiosGet(`account_txs?_stake_address=${stakeAddr}&_after_block_height=${fromHeight}`))
    .filter((t) => t.block_time <= toTime);
  if (!txs.length) return { txs: 0, cnightTxs: [] };
  const info = await koiosPost('tx_info', { _tx_hashes: txs.map((t) => t.tx_hash), _inputs: true, _metadata: false, _assets: true, _withdrawals: false, _certs: false, _scripts: false, _bytecode: false });
  const touches = (io) => io.stake_addr === stakeAddr && (io.asset_list ?? []).some((a) => a.policy_id === CNIGHT_POLICY);
  const cnightTxs = info.filter((tx) => (tx.inputs ?? []).some(touches) || (tx.outputs ?? []).some(touches))
    .map((tx) => ({ tx: tx.tx_hash, blockTime: new Date(tx.tx_timestamp * 1000).toISOString(),
      spent: (tx.inputs ?? []).filter(touches).length, created: (tx.outputs ?? []).filter(touches).length }));
  return { txs: txs.length, cnightTxs };
}

// Gap-tolerant: each address's rate is (capacity at its last valid sample - capacity at
// its first) / time between them, so missing samples in between don't matter. The drop
// rules cover the whole span, gaps included: cNIGHT moves on Cardano are read from the
// chain for the whole span (plus LOOKBACK_H before it), and a balance change, a full
// reservoir or a capacity drop shows in the samples either side of a gap.
const MIN_SPAN_H = 6;
async function report() {
  const params = JSON.parse(readFileSync(join(here, '..', 'data', 'mainnet_params.json'), 'utf8'));
  const decay = params.dust.generation_decay_rate; // SPECK per STAR per second
  const TOL = 0.005;
  const all = readSamples().filter((s, k, a) => a.findIndex((x) => x.at === s.at) === k);
  const samples = all.filter((s) => s.rows);
  const byAddr = new Map();
  for (const s of samples) for (const r of s.rows) {
    if (!byAddr.has(r.cardanoRewardAddress)) byAddr.set(r.cardanoRewardAddress, []);
    byAddr.get(r.cardanoRewardAddress).push({ at: s.at, t: Date.parse(s.at) / 1000, cap: BigInt(r.currentCapacity), max: BigInt(r.maxCapacity), night: BigInt(r.nightBalance), rate: BigInt(r.generationRate), registered: r.registered });
  }
  const addresses = [];
  for (const [addr, all_] of byAddr) {
    const pts = all_.filter((p) => p.registered);
    const first = pts[0], last = pts.at(-1);
    const spanH = pts.length >= 2 ? (last.t - first.t) / 3600 : 0;
    const night = first ? Number(first.night) : 0;
    const perStar = pts.length >= 2 && night > 0 ? Number(last.cap - first.cap) / (last.t - first.t) / night : null; // SPECK/STAR/s
    const fromT = Math.floor((first?.t ?? 0) - LOOKBACK_H * 3600);
    const fromBlock = first ? (await koiosGet(`blocks?block_time=lte.${fromT}&order=block_time.desc&limit=1&select=block_height,block_time`))[0] : null;
    const cardano = first ? await cnightChanges(addr, fromBlock.block_height, last.t) : { txs: 0, cnightTxs: [] };
    const dropped = [];
    if (cardano.cnightTxs.length) dropped.push(`cNIGHT UTXOs changed on Cardano (${cardano.cnightTxs.length} tx)`);
    if (pts.some((p) => p.cap >= p.max)) dropped.push('currentCapacity reached maxCapacity');
    if (pts.some((p) => p.night !== first.night)) dropped.push('nightBalance changed on Midnight');
    if (pts.some((p, k) => k > 0 && p.cap < pts[k - 1].cap)) dropped.push('capacity fell between samples (DUST spent)');
    if (all_.length !== pts.length) dropped.push('not registered in some samples');
    const vs = perStar == null ? null : perStar / decay - 1;
    const status = dropped.length ? 'dropped' : spanH < MIN_SPAN_H ? 'inconclusive' : Math.abs(vs) < TOL ? 'matches' : 'does not match';
    addresses.push({ addr, status, night: night / 1e6, validSamples: pts.length, first: first?.at, last: last?.at, spanHours: Number(spanH.toFixed(2)),
      cardanoTxsInSpan: cardano.txs, cnightTxs: cardano.cnightTxs, capacityShareOfMaxAtEnd: last ? Number(last.cap * 10000n / last.max) / 10000 : null,
      observedSpeckPerStarPerS: perStar, observedDustPerNightPerDay: perStar == null ? null : perStar * 1e6 * 86400 / 1e15,
      declaredSpeckPerStarPerS: first ? Number(first.rate) / night : null, vsParameter: vs, dropped });
  }
  const survivors = addresses.filter((a) => a.status === 'matches' || a.status === 'does not match');
  const verdict = survivors.length < 3 ? 'inconclusive' : survivors.every((a) => a.status === 'matches') ? 'matches' : 'does not match';
  const out = { parameter: { generationDecayRate: decay, dustPerNightPerDay: decay * 1e6 * 86400 / 1e15 }, tolerance: TOL, minSpanHours: MIN_SPAN_H, lookbackHours: LOOKBACK_H,
    samplesTaken: all.length, samplesWithData: samples.length, firstSample: all[0]?.at, lastSample: all.at(-1)?.at,
    indexerRequests: all.at(-1)?.requests, koiosRequests,
    survived: `${survivors.length} of ${addresses.length}`, addresses, verdict,
    rule: 'Rate per address = (capacity at last valid sample - capacity at first) / time between them / NIGHT. Dropped if, anywhere in that span (gaps included), its cNIGHT UTXOs changed on Cardano (from 6 h before the span), its currentCapacity reached maxCapacity, its nightBalance changed, or its capacity fell. Under 6 h between first and last valid sample: inconclusive. Fewer than 3 surviving addresses with at least 6 h: inconclusive overall.' };
  if (!process.env.DRY) writeFileSync(join(here, '..', 'data', 'dust_generation_check.json'), JSON.stringify({ at: new Date().toISOString(), ...out }, null, 2) + '\n');
  console.log(JSON.stringify(out, (k, v) => (k === 'addr' ? v.slice(0, 16) + '…' : v), 2));
}

const step = process.argv[2];
if (step === 'discover') await discover();
else if (step === 'sample') await sample();
else if (step === 'report') await report();
else { console.error('usage: verify_dust_generation.mjs discover|sample|report'); process.exit(2); }
