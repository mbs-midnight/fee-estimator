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
//              indexer request each), SAMPLES times. Appends to data/scan/dustgen/samples.jsonl.
//   report     the observed rate: slope of currentCapacity over time / nightBalance,
//              in SPECK per STAR per second and DUST per NIGHT per day, against the
//              parameter (generation_decay_rate) and 0.7143 DUST/NIGHT/day.
//
// Usage: node --env-file=.env.mainnet scripts/verify_dust_generation.mjs discover|sample|report
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, stats as indexerStats } from './lib/chain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, '..', 'data', 'scan', 'dustgen');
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

async function sample() {
  const { picked } = JSON.parse(readFileSync(join(DIR, 'picked.json'), 'utf8'));
  if (!picked?.length) throw new Error('no addresses picked; run discover first');
  for (let i = 0; i < SAMPLES; i++) {
    const at = new Date();
    let rows = null, error = null;
    try { rows = (await gql(STATUS_Q(picked))).dustGenerationStatus; } catch (e) { error = String(e?.message ?? e).slice(0, 200); }
    appendFileSync(join(DIR, 'samples.jsonl'), JSON.stringify({ i, at: at.toISOString(), rows, error, requests: indexerStats.requests }) + '\n');
    console.log(`${at.toISOString()} sample ${i + 1}/${SAMPLES}${error ? ' ERROR ' + error : ''} (indexer requests ${indexerStats.requests})`);
    if (i < SAMPLES - 1) await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

function report() {
  const params = JSON.parse(readFileSync(join(here, '..', 'data', 'mainnet_params.json'), 'utf8'));
  const decay = params.dust.generation_decay_rate; // SPECK per STAR per second
  const samples = readFileSync(join(DIR, 'samples.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((s) => s.rows);
  const byAddr = new Map();
  for (const s of samples) for (const r of s.rows) {
    if (!byAddr.has(r.cardanoRewardAddress)) byAddr.set(r.cardanoRewardAddress, []);
    byAddr.get(r.cardanoRewardAddress).push({ t: Date.parse(s.at) / 1000, cap: Number(BigInt(r.currentCapacity)), max: Number(BigInt(r.maxCapacity)), night: Number(BigInt(r.nightBalance)), rate: Number(BigInt(r.generationRate)) });
  }
  const perAddr = [];
  for (const [addr, pts] of byAddr) {
    const usable = pts.filter((p) => p.cap < p.max && p.night === pts[0].night);
    if (usable.length < 3) { perAddr.push({ addr, note: 'too few points below cap or NIGHT balance changed' }); continue; }
    // least-squares slope of capacity over time (SPECK/s)
    const n = usable.length, mt = usable.reduce((a, p) => a + p.t, 0) / n, mc = usable.reduce((a, p) => a + p.cap, 0) / n;
    const slope = usable.reduce((a, p) => a + (p.t - mt) * (p.cap - mc), 0) / usable.reduce((a, p) => a + (p.t - mt) ** 2, 0);
    const perStar = slope / usable[0].night;
    perAddr.push({ addr: addr.slice(0, 14) + '…', night: usable[0].night / 1e6, points: n, hours: (usable.at(-1).t - usable[0].t) / 3600,
      observedSpeckPerStarPerS: perStar, declaredSpeckPerStarPerS: usable[0].rate / usable[0].night,
      observedDustPerNightPerDay: perStar * 1e6 * 86400 / 1e15, vsParameter: perStar / decay - 1 });
  }
  const ok = perAddr.filter((a) => a.observedSpeckPerStarPerS);
  const out = { parameter: { generationDecayRate: decay, dustPerNightPerDay: decay * 1e6 * 86400 / 1e15 }, samples: samples.length,
    indexerRequests: samples.at(-1)?.requests, addresses: perAddr,
    maxAbsDeviation: ok.length ? Math.max(...ok.map((a) => Math.abs(a.vsParameter))) : null,
    verdict: ok.length >= 3 && Math.max(...ok.map((a) => Math.abs(a.vsParameter))) < 0.005 ? 'matches' : ok.length < 3 ? 'insufficient data' : 'does not match' };
  writeFileSync(join(here, '..', 'data', 'dust_generation_check.json'), JSON.stringify({ at: new Date().toISOString(), ...out }, null, 2) + '\n');
  console.log(JSON.stringify(out, null, 2));
}

const step = process.argv[2];
if (step === 'discover') await discover();
else if (step === 'sample') await sample();
else if (step === 'report') report();
else { console.error('usage: verify_dust_generation.mjs discover|sample|report'); process.exit(2); }
