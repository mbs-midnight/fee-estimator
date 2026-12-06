// pin_families.mjs -- one-off: pin each preset in src/presets.json to a family
// (see familyKey in scripts/lib/txshape.mjs) by looking up its source
// transaction: contract addresses and entry points from the indexer, shape from
// the raw transaction, and the source block's time. One batched request.
//
// After this, the weekly refresh updates each preset from its own family only.
// Usage: node scripts/refresh/pin_families.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { gql, hexToBytes, ledger, statsLine } from '../lib/chain.mjs';
import { parseTx, familyKey } from '../lib/txshape.mjs';

const P = JSON.parse(readFileSync('src/presets.json', 'utf8'));
const q = P.presets.map((p, i) => `t${i}: transactions(offset:{hash:"${p.source.hash}"}) { __typename ... on RegularTransaction { hash raw block { height timestamp } contractActions { __typename address ... on ContractCall { entryPoint } } } }`).join(' ');
const d = await gql(`{ ${q} }`);
P.presets.forEach((p, i) => {
  const t = (d[`t${i}`] ?? []).find((x) => x.hash === p.source.hash);
  if (!t) throw new Error(`${p.id}: source ${p.source.hash} not found`);
  const shape = parseTx(ledger.Transaction.deserialize('signature', 'proof', 'binding', hexToBytes(t.raw)).toString(false));
  const fam = familyKey(shape, t.contractActions);
  const ts = t.block.timestamp;
  p.familyKey = fam.key;
  p.familyLabel = fam.label;
  p.source.time = new Date(ts < 1e12 ? ts * 1000 : ts).toISOString();
  p.status = { state: 'measured', updatedAt: P.generatedAt, window: P.counts.range, familyCount: null };
  console.log(`${p.id.padEnd(20)} ${fam.key.length > 90 ? fam.key.slice(0, 90) + '…' : fam.key}  (${fam.label})`);
});
writeFileSync('src/presets.json', JSON.stringify(P, null, 2) + '\n');
console.error(statsLine());
