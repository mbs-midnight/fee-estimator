// scan_mainnet.mjs -- cost every RegularTransaction in a range of ledger-9
// mainnet blocks and record three fees for each:
//
//   fee       what the chain charged: the indexer's paid fee, which it takes
//             from applying the transaction to the ledger
//             (midnight-indexer chain-indexer/src/domain/ledger_state.rs:152).
//   exactFee  Transaction.fees(parentParams) from @midnightntwrk/ledger-v9.
//   modelFee  src/model.js feeDust() on the five cost fractions of
//             tx.cost(parentParams) and the parent block's price and factors.
//
// Each transaction is costed against the ledgerParameters of its PARENT block,
// the prices it was charged at. (The ../load-test scripts used the tip's.)
//
// Resumable: output goes to data/scan/l9_<from>_<to>.jsonl with a checkpoint
// beside it; rerunning the same range continues after the last complete batch.
//
// Usage: npm run scan -- <from> <to>
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync, truncateSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, decodeParams, blockLimits, hexToBytes, ledger, stats, statsLine } from './lib/chain.mjs';
import { parseTx, transcriptNetting, classify, familyKey } from './lib/txshape.mjs';
import { feeDust, SPECKS_PER_DUST } from '../src/model.js';

const here = dirname(fileURLToPath(import.meta.url));
const [fromArg, toArg] = process.argv.slice(2);
if (!fromArg || !toArg) { console.error('usage: scan_mainnet.mjs <from> <to>'); process.exit(1); }
const from = Number(fromArg), to = Number(toArg);

const dir = join(here, '..', 'data', 'scan');
mkdirSync(dir, { recursive: true });
const outFile = join(dir, `l9_${from}_${to}.jsonl`);
const ckptFile = outFile + '.ckpt.json';

let ckpt = { from, to, next: from, bytes: 0, tx: 0, requests: 0 };
if (existsSync(ckptFile)) {
  ckpt = JSON.parse(readFileSync(ckptFile, 'utf8'));
  // Drop anything written after the last checkpoint (a batch that died midway).
  if (existsSync(outFile) && statSync(outFile).size > ckpt.bytes) truncateSync(outFile, ckpt.bytes);
  console.error(`resuming at ${ckpt.next} (${ckpt.tx} tx so far, ${ckpt.requests} requests in earlier runs)`);
} else {
  writeFileSync(outFile, '');
}

const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];
const paramCache = new Map();
const paramsFor = (hex) => {
  let e = paramCache.get(hex);
  if (!e) {
    const params = decodeParams(hex);
    const fp = params.feePrices;
    e = { params, lim: blockLimits(params), price: fp.overallPrice,
      factors: { read: fp.readFactor, compute: fp.computeFactor, block: fp.blockUsageFactor, write: fp.writeFactor } };
    if (paramCache.size > 64) paramCache.clear();
    paramCache.set(hex, e);
  }
  return e;
};

function costTx(t, block, parent) {
  const bytes = t.raw.length / 2;
  const kind = (t.contractActions ?? []).map((a) => a.__typename).join(',') || 'transfer';
  const ts = block.timestamp;
  const actions = (t.contractActions ?? []).map((a) => ({ __typename: a.__typename, address: a.address, entryPoint: a.entryPoint }));
  const base = { net: 'mainnet', height: block.height, time: ts == null ? null : new Date(ts < 1e12 ? ts * 1000 : ts).toISOString(), hash: t.hash, kind, bytes, result: t.transactionResult?.status ?? null, fee: t.fee, actions };
  try {
    const { params, lim, price, factors } = paramsFor(parent.ledgerParameters);
    const tx = ledger.Transaction.deserialize('signature', 'proof', 'binding', hexToBytes(t.raw));
    const c = tx.cost(params, false);
    const abs = { read_time: Number(c.readTime), compute_time: Number(c.computeTime), block_usage: Number(c.blockUsage), bytes_written: Number(c.bytesWritten), bytes_churned: Number(c.bytesChurned) };
    const frac = Object.fromEntries(DIMS.map((k) => [k, abs[k] / lim[k]]));
    let exactFee = null;
    try { exactFee = tx.fees(params, false).toString(); } catch (e) { exactFee = `error: ${String(e?.message ?? e).slice(0, 80)}`; }
    const modelFee = Math.round(feeDust(frac, price, factors) * SPECKS_PER_DUST).toString();
    const shape = parseTx(tx.toString(false));
    const netting = transcriptNetting(shape);
    const fam = familyKey(shape, actions);
    // The time the wallet dated its DUST spend at. Wallet SDK 2 dates a spend at the
    // timestamp of the newest block it had synced (not wall clock); see data/local_measurements.md.
    const ctimes = [...(tx.intents?.values?.() ?? [])].map((i) => i.dustActions?.ctime).filter(Boolean).map((d) => d.getTime());
    const dustCtime = ctimes.length ? new Date(Math.max(...ctimes)).toISOString() : null;
    return {
      familyKey: fam.key, familyLabel: fam.label, dustCtime,
      ...base, exactFee, modelFee, abs,
      pct: Object.fromEntries(DIMS.map((k) => [k, 100 * frac[k]])),
      price, factors,
      class: classify(shape, kind),
      shape: { ...shape, calls: shape.calls.map((x) => ({ intent: x.intent, entry: x.entry, g: x.g, f: x.f, claimedCalls: x.claimedCalls, logs: x.logs })) },
      netting: { perSegment: netting.perSegment, pooled: netting.pooled, fallible: netting.fallible },
    };
  } catch (e) {
    return { ...base, error: String(e?.message ?? e).slice(0, 160) };
  }
}

const TXQ = `transactions { __typename ... on RegularTransaction { hash fee raw transactionResult { status } contractActions { __typename address ... on ContractCall { entryPoint } } } }`;
const B = 8;
const reqAtStart = ckpt.requests;
let prev = null;
for (let s = ckpt.next; s <= to; s += B) {
  const parts = [];
  for (let i = 0; i < B && s + i <= to; i++) parts.push(`b${i}: block(offset:{height:${s + i}}) { height timestamp ledgerParameters ${TXQ} }`);
  const data = await gql(`{ ${parts.join(' ')} }`); // throws after retries: rerun resumes here
  const blocks = Object.values(data).filter(Boolean).sort((a, b) => a.height - b.height);
  let lines = '';
  for (const b of blocks) {
    if (!prev || prev.height !== b.height - 1) prev = (await gql(`{ block(offset:{height:${b.height - 1}}) { height ledgerParameters } }`)).block;
    for (const t of b.transactions ?? []) {
      if (t.__typename !== 'RegularTransaction' || !t.raw) continue;
      lines += JSON.stringify(costTx(t, b, prev)) + '\n';
      ckpt.tx++;
    }
    prev = b;
  }
  if (lines) appendFileSync(outFile, lines);
  ckpt.next = s + B;
  ckpt.bytes = statSync(outFile).size;
  ckpt.requests = reqAtStart + stats.requests;
  writeFileSync(ckptFile, JSON.stringify(ckpt));
  if ((s - from) % 400 < B) console.error(`...${s} (${ckpt.tx} tx) ${statsLine()}`);
}
ckpt.done = true;
writeFileSync(ckptFile, JSON.stringify(ckpt));
console.error(`done ${from}-${to}: ${ckpt.tx} tx; this run ${statsLine()}; total requests for range ${ckpt.requests}`);
