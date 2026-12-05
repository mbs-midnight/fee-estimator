// scan_mainnet.mjs -- cost every RegularTransaction in a range of ledger-9
// mainnet blocks and record what the chain charged.
//
// Ported from ../load-test/decompose_v8.mjs and stagenet/decompose_all.mjs.
// Two changes from those scripts:
//   1. Each transaction is costed against the ledgerParameters of its PARENT
//      block, which are the prices it was charged at. The old scripts used the
//      tip's parameters for every transaction; fee factors move every block, so
//      that alone put ~2% of noise into modeled vs charged.
//   2. Block limits are read through normalizeFullness (see lib/chain.mjs), not
//      by regex on toString().
//
// `fee` is the indexer's paid fee, which the indexer takes from applying the
// transaction to the ledger (midnight-indexer chain-indexer/src/domain/ledger_state.rs,
// `transaction.paid_fees = fees`). `wasmFee` is Transaction.fees(parentParams)
// from @midnightntwrk/ledger-v9: it uses the default verifier-key size, where
// the node uses the real VK size from state (structure.rs fees_with_impl), so
// the two can differ for contract calls.
//
// Usage: node scripts/scan_mainnet.mjs <from> <to> > data/shapes_mainnet_l9.jsonl
import { gql, decodeParams, blockLimits, hexToBytes, ledger } from './lib/chain.mjs';

const [fromArg, toArg] = process.argv.slice(2);
if (!fromArg || !toArg) { console.error('usage: scan_mainnet.mjs <from> <to>'); process.exit(1); }
const from = Number(fromArg), to = Number(toArg);

const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];
const paramCache = new Map(); // hex -> { params, lim }
const paramsFor = (hex) => {
  let e = paramCache.get(hex);
  if (!e) {
    const params = decodeParams(hex);
    e = { params, lim: blockLimits(params), price: params.feePrices.overallPrice };
    if (paramCache.size > 64) paramCache.clear();
    paramCache.set(hex, e);
  }
  return e;
};

// Shape detail from the transaction's debug print. Cheap, and robust enough for
// classification; the costs themselves come from tx.cost().
function shape(tx) {
  let s;
  try { s = tx.toString(false); } catch { return {}; }
  const count = (re) => (s.match(re) || []).length;
  return {
    unshieldedInputs: count(/UtxoSpend/g),
    unshieldedOutputs: count(/UtxoOutput/g),
    calls: count(/ContractCall\b/g),
    deploys: count(/ContractDeploy\b/g),
    maintenance: count(/MaintenanceUpdate\b/g),
    dustSpends: count(/DustSpend\b/g),
    dustRegistrations: count(/DustRegistration\b/g),
    // ledger-9 `log` op in a call transcript emits a ContractLog event.
    logOps: count(/\bLog\b|\blog\s*\{|Op::Log/g),
    // Non-empty claimed_contract_calls marks a contract-to-contract call.
    claimedContractCalls: count(/claimed_contract_calls: \{\s*[^}\s]/g),
    // Which segments carry intents / offers. Segment 0 is guaranteed.
    fallibleCoins: /fallible_coins: \{\s*[^}\s]/.test(s),
    guaranteedCoins: /guaranteed_coins: Some/.test(s),
  };
}

function costTx(t, block, parent) {
  const bytes = t.raw.length / 2;
  const kind = (t.contractActions ?? []).map((a) => a.__typename).join(',') || 'transfer';
  const base = { net: 'mainnet', height: block.height, hash: t.hash, kind, bytes, fee: t.fee, result: t.transactionResult?.status };
  try {
    const { params, lim, price } = paramsFor(parent.ledgerParameters);
    const tx = ledger.Transaction.deserialize('signature', 'proof', 'binding', hexToBytes(t.raw));
    const c = tx.cost(params, false);
    const abs = { read_time: Number(c.readTime), compute_time: Number(c.computeTime), block_usage: Number(c.blockUsage), bytes_written: Number(c.bytesWritten), bytes_churned: Number(c.bytesChurned) };
    const pct = Object.fromEntries(DIMS.map((k) => [k, (100 * abs[k]) / lim[k]]));
    let wasmFee = null;
    try { wasmFee = tx.fees(params, false).toString(); } catch {}
    const fp = params.feePrices;
    return {
      ...base, wasmFee, abs, pct,
      prices: { overall: price, read: fp.readFactor, compute: fp.computeFactor, block: fp.blockUsageFactor, write: fp.writeFactor },
      detail: shape(tx),
    };
  } catch (e) {
    return { ...base, error: String(e?.message ?? e).slice(0, 160) };
  }
}

const TXQ = `transactions { __typename ... on RegularTransaction { hash fee raw transactionResult { status } contractActions { __typename } } }`;
const B = 8;
let n = 0, prev = null;
if (from > 1) prev = (await gql(`{ block(offset:{height:${from - 1}}) { height ledgerParameters } }`)).block;
for (let s = from; s <= to; s += B) {
  const parts = [];
  for (let i = 0; i < B && s + i <= to; i++) parts.push(`b${i}: block(offset:{height:${s + i}}) { height timestamp ledgerParameters ${TXQ} }`);
  let data;
  try { data = await gql(`{ ${parts.join(' ')} }`); } catch (e) { console.error('skip', s, e.message); prev = null; continue; }
  const blocks = Object.values(data).filter(Boolean).sort((a, b) => a.height - b.height);
  for (const b of blocks) {
    if (!prev || prev.height !== b.height - 1) {
      prev = (await gql(`{ block(offset:{height:${b.height - 1}}) { height ledgerParameters } }`)).block;
    }
    for (const t of b.transactions ?? []) {
      if (t.__typename !== 'RegularTransaction' || !t.raw) continue;
      console.log(JSON.stringify(costTx(t, b, prev)));
      n++;
    }
    prev = b;
  }
  if ((s - from) % 800 < B) console.error(`...${s} (${n} tx)`);
}
console.error('done', n, 'tx');
