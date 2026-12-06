// dust_only_probe.mjs -- read-only look at the "DUST spend only" transactions
// (one intent, one DUST spend, nothing else) that make up most of ledger-9
// mainnet traffic. Samples one 8-block batch every <step> blocks from the
// ledger-9 boundary to the tip and records, per transaction, only what the
// chain shows anyone: size, fee, v_fee, TTL and ctime relative to block time,
// the intent's segment id, and whether its DUST nullifier has been seen before.
// It does not attempt to link spends to wallets.
//
// Output: data/scan/dust_only_probe.jsonl (git-ignored); summary on stdout.
// Usage: npm run dust-probe -- [step=2000]
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { gql, hexToBytes, ledger, statsLine } from './lib/chain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const step = Number(process.argv[2] ?? 2000);
const meta = JSON.parse(readFileSync(join(here, '..', 'data', 'mainnet_params.json'), 'utf8'));
const first = meta.ledger9Boundary.firstLedger9Height;
const tip = (await gql('{ block { height } }')).block.height;

const TXQ = `transactions { __typename ... on RegularTransaction { hash fee raw transactionResult { status } } }`;
const rows = [], blocks = [];
const seenNullifiers = new Set();
let repeatedNullifiers = 0;
for (let h = first; h + 8 <= tip; h += step) {
  const parts = Array.from({ length: 8 }, (_, i) => `b${i}: block(offset:{height:${h + i}}) { height timestamp ${TXQ} }`);
  const d = await gql(`{ ${parts.join(' ')} }`);
  for (const b of Object.values(d).filter(Boolean)) {
    const bt = b.timestamp < 1e12 ? b.timestamp * 1000 : b.timestamp;
    let nOnly = 0, nOther = 0;
    for (const t of b.transactions ?? []) {
      if (t.__typename !== 'RegularTransaction' || !t.raw) continue;
      let tx;
      try { tx = ledger.Transaction.deserialize('signature', 'proof', 'binding', hexToBytes(t.raw)); } catch { nOther++; continue; }
      const intents = [...(tx.intents ?? new Map()).entries()];
      const only = intents.length === 1 && !tx.guaranteedOffer && (tx.fallibleOffer?.size ?? 0) === 0
        && intents[0][1].actions.length === 0 && !intents[0][1].guaranteedUnshieldedOffer && !intents[0][1].fallibleUnshieldedOffer
        && (intents[0][1].dustActions?.spends.length ?? 0) > 0 && (intents[0][1].dustActions?.registrations.length ?? 0) === 0;
      if (!only) { nOther++; continue; }
      nOnly++;
      const [seg, intent] = intents[0];
      const da = intent.dustActions;
      const spends = da.spends;
      const nulls = spends.map((s) => String(s.oldNullifier));
      for (const n of nulls) { if (seenNullifiers.has(n)) repeatedNullifiers++; seenNullifiers.add(n); }
      rows.push({
        height: b.height, blockTime: bt, bytes: t.raw.length / 2, fee: t.fee, result: t.transactionResult?.status,
        spends: spends.length, vFee: spends.map((s) => s.vFee.toString()),
        segment: seg,
        ttlMinusBlockS: (intent.ttl.getTime() - bt) / 1000,
        blockMinusCtimeS: (bt - da.ctime.getTime()) / 1000,
      });
    }
    blocks.push({ height: b.height, time: bt, dustOnly: nOnly, other: nOther });
  }
}
writeFileSync(join(here, '..', 'data', 'scan', 'dust_only_probe.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(here, '..', 'data', 'scan', 'dust_only_blocks.json'), JSON.stringify(blocks));
console.log(JSON.stringify({ step, from: first, to: tip, sampledBlocks: blocks.length, dustOnlyTx: rows.length, distinctNullifiers: seenNullifiers.size, repeatedNullifiers }, null, 2));
console.error(statsLine());
