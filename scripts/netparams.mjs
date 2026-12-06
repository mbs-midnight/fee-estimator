// netparams.mjs -- decode live mainnet ledgerParameters with
// @midnightntwrk/ledger-v9 and write data/mainnet_params.json.
//
// Also finds the ledger-9 upgrade boundary: the first block whose
// ledgerParameters deserialize with the ledger-9 decoder (the ledger-8
// parameter encoding is a different tagged version and is rejected).
//
// Usage: BLOCKFROST_PROJECT_ID=... node scripts/netparams.mjs [--boundary]
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, decodeParams, summarizeParams, indexerLabel, statsLine } from './lib/chain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const iso = (ts) => new Date(ts < 1e12 ? ts * 1000 : ts).toISOString();
const tip = (await gql('{ block { height hash timestamp protocolVersion ledgerParameters } }')).block;
const params = decodeParams(tip.ledgerParameters);
const summary = summarizeParams(params);

const isV9At = async (h) => {
  const b = (await gql(`{ block(offset:{height:${h}}) { height ledgerParameters protocolVersion } }`)).block;
  try { decodeParams(b.ledgerParameters); return { ok: true, pv: b.protocolVersion }; } catch { return { ok: false, pv: b.protocolVersion }; }
};

let boundary = null;
if (process.argv.includes('--boundary')) {
  // Binary search for the first height that decodes as ledger 9.
  let lo = 1, hi = tip.height;
  if ((await isV9At(lo)).ok) boundary = { firstLedger9Height: lo, note: 'genesis already decodes as ledger 9' };
  else {
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await isV9At(mid)).ok) hi = mid; else lo = mid;
    }
    const first = (await gql(`{ block(offset:{height:${hi}}) { height hash timestamp protocolVersion } }`)).block;
    const prev = (await gql(`{ block(offset:{height:${lo}}) { height timestamp protocolVersion } }`)).block;
    boundary = {
      firstLedger9Height: first.height,
      firstLedger9Hash: first.hash,
      firstLedger9Time: iso(first.timestamp),
      lastLedger8Time: iso(prev.timestamp),
      protocolVersionBefore: prev.protocolVersion,
      protocolVersionAfter: first.protocolVersion,
    };
  }
}

const out = {
  network: 'mainnet',
  source: indexerLabel(),
  decoder: '@midnightntwrk/ledger-v9 ' + JSON.parse(readFileSync(join(here, '..', 'node_modules', '@midnightntwrk', 'ledger-v9', 'package.json'), 'utf8')).version,
  block: { height: tip.height, hash: tip.hash, timestamp: tip.timestamp, iso: iso(tip.timestamp), protocolVersion: tip.protocolVersion },
  ...(boundary ? { ledger9Boundary: boundary } : {}),
  ...summary,
  ledgerParametersHex: tip.ledgerParameters,
};
writeFileSync(join(here, '..', 'data', 'mainnet_params.json'), JSON.stringify(out, null, 2) + '\n');
const { ledgerParametersHex, ...printable } = out;
console.log(JSON.stringify(printable, null, 2));
console.error(statsLine());
