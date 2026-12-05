// preflight.mjs -- cheap checks before a mainnet scan (about 10 requests).
//
// 1. Which indexer answers, and whether any response header names a version.
//    The v4 GraphQL API has no version query, so the version check is mostly
//    functional (2-4).
// 2. Schema introspection: the v4 types a ledger-9 indexer (4.4.101+) serves.
// 3. The tip's ledgerParameters decode with @midnightntwrk/ledger-v9 1.0.2.
// 4. A recent regular transaction deserializes with ledger-v9 and costs.
// Exits non-zero if 3 or 4 fails.
//
// Usage: npm run preflight
import { gql, probeHeaders, decodeParams, summarizeParams, hexToBytes, ledger, indexerLabel, statsLine } from './lib/chain.mjs';

let ok = true;
console.log('indexer:', indexerLabel());

const headers = await probeHeaders();
const versionish = Object.entries(headers).filter(([k]) => /version|server|indexer|x-/i.test(k) && !/cookie|token|key/i.test(k));
console.log('headers that might name a version:', versionish.length ? Object.fromEntries(versionish) : 'none');

const intro = await gql('{ __schema { types { name } } }');
const types = new Set(intro.__schema.types.map((t) => t.name));
for (const t of ['RegularTransaction', 'DustLedgerEvent', 'DustGenerationDtimeUpdate', 'TransactionResult', 'ContractCall', 'ContractDeploy']) {
  console.log(`  schema type ${t.padEnd(26)} ${types.has(t) ? 'present' : 'MISSING'}`);
}
const txFields = (await gql('{ __type(name:"RegularTransaction") { fields { name } } }')).__type.fields.map((f) => f.name);
console.log('  RegularTransaction.fee field:', txFields.includes('fee') ? 'present' : 'MISSING');

const tip = (await gql('{ block { height hash timestamp protocolVersion ledgerParameters } }')).block;
console.log(`tip: height ${tip.height}, protocolVersion ${tip.protocolVersion}, time ${new Date(tip.timestamp < 1e12 ? tip.timestamp * 1000 : tip.timestamp).toISOString()}`);
try {
  const p = summarizeParams(decodeParams(tip.ledgerParameters));
  console.log('  tip ledgerParameters decode with ledger-v9: OK; overall_price', p.fee_prices.overall_price, 'min_block_price', p.min_block_price);
} catch (e) {
  ok = false;
  console.log('  tip ledgerParameters DO NOT decode with ledger-v9 1.0.2:', String(e.message ?? e).slice(0, 200));
}

// Walk back from the tip until a block with a regular transaction turns up.
let found = null;
for (let h = tip.height; h > tip.height - 400 && !found; h -= 20) {
  const parts = Array.from({ length: 20 }, (_, i) => `b${i}: block(offset:{height:${h - i}}) { height transactions { __typename ... on RegularTransaction { hash fee raw } } }`);
  const d = await gql(`{ ${parts.join(' ')} }`);
  for (const b of Object.values(d).filter(Boolean)) {
    const t = (b.transactions ?? []).find((x) => x.__typename === 'RegularTransaction' && x.raw);
    if (t) { found = { ...t, height: b.height }; break; }
  }
}
if (!found) console.log('no regular transaction in the last 400 blocks (not a failure; chain may be quiet)');
else {
  try {
    const parent = (await gql(`{ block(offset:{height:${found.height - 1}}) { ledgerParameters } }`)).block;
    const params = decodeParams(parent.ledgerParameters);
    const tx = ledger.Transaction.deserialize('signature', 'proof', 'binding', hexToBytes(found.raw));
    const c = tx.cost(params, false);
    console.log(`  tx at ${found.height} deserializes with ledger-v9: OK; charged ${found.fee} SPECK, wasm fees() ${tx.fees(params, false)} SPECK, bytesWritten ${c.bytesWritten}`);
  } catch (e) {
    ok = false;
    console.log(`  tx at ${found.height} does NOT deserialize/cost with ledger-v9 1.0.2:`, String(e.message ?? e).slice(0, 200));
  }
}
console.log(statsLine());
process.exit(ok ? 0 : 1);
