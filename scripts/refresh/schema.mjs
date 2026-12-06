// schema.mjs -- check that the data source serves the parts of the Midnight
// indexer v4 GraphQL schema the refresh jobs use. One introspection request.
// Throws SchemaMismatch, listing everything missing, if it doesn't.
import { gql, SchemaMismatch } from '../lib/chain.mjs';

// type -> fields (or input fields / enum values) the scripts depend on.
export const REQUIRED = {
  Query: { fields: ['block'] },
  BlockOffset: { inputFields: ['height'] },
  Block: { fields: ['height', 'hash', 'timestamp', 'protocolVersion', 'ledgerParameters', 'transactions'] },
  RegularTransaction: { fields: ['hash', 'fee', 'raw', 'transactionResult', 'contractActions'] },
  TransactionResult: { fields: ['status'] },
  ContractAction: { fields: ['address'] },
  ContractCall: { fields: ['address', 'entryPoint'] },
  TransactionResultStatus: { enumValues: ['SUCCESS', 'PARTIAL_SUCCESS', 'FAILURE'] },
};

export async function checkSchema() {
  const names = Object.keys(REQUIRED);
  const q = names.map((n, i) => `t${i}: __type(name: "${n}") { name kind fields { name args { name } } inputFields { name } enumValues { name } }`).join(' ');
  const d = await gql(`{ ${q} }`);
  const missing = [];
  names.forEach((n, i) => {
    const t = d[`t${i}`];
    if (!t) { missing.push(`type ${n}`); return; }
    for (const [kind, want] of Object.entries(REQUIRED[n])) {
      const have = new Set((t[kind] ?? []).map((x) => x.name));
      for (const w of want) if (!have.has(w)) missing.push(`${n}.${w}`);
    }
    if (n === 'Query') {
      const block = t.fields.find((f) => f.name === 'block');
      if (block && !block.args.some((a) => a.name === 'offset')) missing.push('Query.block(offset:)');
    }
  });
  if (missing.length) throw new SchemaMismatch(`indexer schema is missing: ${missing.join(', ')}`);
  return { checked: names.length };
}
