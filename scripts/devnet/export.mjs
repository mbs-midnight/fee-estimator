// export.mjs -- condense out/{prove,inflight,ctime}.json into src/local_measurements.json,
// the dated, machine-labeled local-devnet measurements the page cites.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => JSON.parse(readFileSync(path.join(here, 'out', f), 'utf8'));
const prove = read('prove.json'), inflight = read('inflight.json'), ctime = read('ctime.json');
const pick = (s) => ({ medianMs: Math.round(s.median), p90Ms: Math.round(s.p90), n: s.n });
const built = inflight.steps.filter((s) => s.outcome === 'built').length;
const refused = inflight.steps.find((s) => s.outcome === 'refused');
const smallestFirst = inflight.steps.filter((s) => s.outcome === 'built').every((s) => {
  const avail = s.availableBefore.filter((c) => c.dust > 0).map((c) => c.dust);
  return s.coinsTaken.length === 1 && s.coinsTaken[0].dust === Math.min(...avail);
});
const lags = ctime.samples.map((s) => s.ctimeBehindWallClockS);
const out = {
  measuredOn: new Date().toISOString().slice(0, 10),
  where: 'local devnet (node 2.1.101, indexer 4.4.101), scripts/devnet',
  machine: { cpu: prove.machine.cpu, cores: prove.machine.cores, proofServer: prove.machine.proofServer, proofServerJobCapacity: prove.machine.proofServerReady.jobCapacity },
  walletSdk: '2.0.1',
  note: 'Proving time depends on the machine and proof server, not on the network.',
  prove: {
    dustOnlySpend: pick(prove.results.dustOnlySpend),
    unshieldedTransfer: pick(prove.results.unshieldedTransfer),
    shieldedTransfer2Outputs: pick(prove.results.shieldedTransfer2Outputs),
    contractCallCircuit: pick(prove.results.contractCall.circuit),
    contractCallDustSpend: pick(prove.results.contractCall.dustSpend),
  },
  inflight: {
    dustCoins: inflight.startCoins.length,
    builtAndHeld: built,
    refusedAt: refused ? refused.k : null,
    refusal: refused ? refused.error : null,
    includedInOneBlock: new Set((inflight.includedIn ?? []).map((b) => b.height)).size === 1,
    coinSelection: smallestFirst ? 'smallest available coin first' : 'not smallest-first',
  },
  ctime: {
    datedAt: ctime.verdict === 'ctime is a block timestamp' ? 'a block timestamp (the newest block the wallet had synced)' : ctime.verdict,
    lagBehindWallClockS: [Math.min(...lags), Math.max(...lags)],
  },
};
writeFileSync(path.join(here, '..', '..', 'src', 'local_measurements.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
