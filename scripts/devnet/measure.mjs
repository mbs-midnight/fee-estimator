// measure.mjs -- local-devnet measurements for the estimator. Never touches mainnet.
//
//   setup        fund a "sponsor" wallet with 4 NIGHT UTXOs of different sizes, registered for DUST
//   ctime        how SDK 2.0.1 dates a DUST spend: wall clock at build, or a block's timestamp
//   prove        proving time, 10 runs each: DUST-only spend, unshielded transfer,
//                2-output shielded transfer, contract call (counter.increment)
//   inflight     with N DUST coins: build k = 1..N+2 transactions without submitting, record what
//                each build takes and whether it succeeds; then submit the built ones together
//
// Usage: node measure.mjs setup|ctime|prove|inflight|all   (writes out/<phase>.json)
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ledger from '@midnightntwrk/ledger-v9';
import { WalletTransaction, ProtocolVersion } from '@midnightntwrk/wallet-sdk';
import { openWallet, GENESIS_SEED, SEEDS, NIGHT, STAR_PER_NIGHT, sleep, until, stats, gql, LOCAL } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, 'out');
mkdirSync(OUT, { recursive: true });
const save = (name, obj) => { writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(obj, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)); console.log(`wrote out/${name}.json`); };
const RUNS = Number(process.env.RUNS ?? 10);
const machine = {
  cpu: cpus()[0]?.model, cores: cpus().length, memGiB: Math.round(totalmem() / 2 ** 30),
  proofServer: await (await fetch(`${LOCAL.proofServer}/version`)).text(),
  proofServerReady: await (await fetch(`${LOCAL.proofServer}/ready`)).json(),
};

const V9 = ProtocolVersion.makeRange(ProtocolVersion.V9NativeForkVersion, ProtocolVersion.MaxSupportedVersion);
/** The ledger-v9 Transaction inside a facade handle. */
function toLedger(handle) {
  if (handle && typeof handle.intents !== 'undefined' && typeof handle.serialize === 'function') return handle;
  const r = WalletTransaction.unwrapWithin(handle, V9);
  if (r._tag === 'Left') throw r.left;
  return r.right;
}
const dustCtimes = (tx) => [...(toLedger(tx).intents ?? new Map()).values()].map((i) => i.dustActions?.ctime).filter(Boolean);

async function recentBlocks(n = 30) {
  const tip = (await gql('{ block { height timestamp } }')).block;
  const parts = Array.from({ length: n }, (_, i) => `b${i}: block(offset:{height:${tip.height - i}}) { height timestamp }`);
  const d = await gql(`{ ${parts.join(' ')} }`);
  return Object.values(d).filter(Boolean).map((b) => ({ height: b.height, time: new Date(b.timestamp < 1e12 ? b.timestamp * 1000 : b.timestamp) }));
}

// ---------------------------------------------------------------------------------------
const SIZES = [10_000n, 20_000n, 40_000n, 80_000n]; // NIGHT per sponsor UTXO: different, so DUST coins differ

async function setup() {
  const sponsor = await openWallet(SEEDS.sponsor);
  await sleep(5000);
  let d = await sponsor.dust();
  if (d.nightUtxos.filter((u) => u.registered).length >= SIZES.length && d.dustCoins.length >= SIZES.length) {
    console.log('sponsor already set up', d); await sponsor.stop(); return d;
  }
  const g = await openWallet(GENESIS_SEED); await g.ready();
  const send = async (amount) => {
    const before = (await sponsor.dust()).nightUtxos.length;
    const { finalized } = await g.buildTransfer('unshielded', NIGHT, [{ amount: amount * STAR_PER_NIGHT, to: sponsor }]);
    await g.submit(finalized);
    await until('NIGHT arrives', async () => (await sponsor.dust()).nightUtxos.length > before, 300_000);
  };
  // One UTXO, register it; NIGHT sent to a registered address then arrives registered (x402 bench pattern).
  if (d.nightUtxos.length === 0) await send(SIZES[0]);
  if ((await sponsor.dust()).nightUtxos.some((u) => !u.registered)) {
    await sponsor.registerAll();
    await until('registration applied', async () => { const s = await sponsor.dust(); return s.nightUtxos.length && s.nightUtxos.every((u) => u.registered); }, 300_000);
  }
  for (const amt of SIZES.slice((await sponsor.dust()).nightUtxos.length)) await send(amt);
  d = await until(`${SIZES.length} registered UTXOs with DUST`, async () => {
    const s = await sponsor.dust();
    return s.nightUtxos.filter((u) => u.registered).length >= SIZES.length && s.dustCoins.length >= SIZES.length ? s : undefined;
  }, 600_000);
  await g.stop(); await sponsor.stop();
  console.log('sponsor ready', d);
  return d;
}

// ---------------------------------------------------------------------------------------
async function ctime() {
  const sponsor = await openWallet(SEEDS.sponsor); await sponsor.ready();
  const sink = await openWallet(SEEDS.sink);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const wallBefore = new Date();
    const { finalized, builtAt } = await sponsor.buildTransfer('unshielded', NIGHT, [{ amount: 1n * STAR_PER_NIGHT, to: sink }]);
    const blocks = await recentBlocks(40);
    for (const ct of dustCtimes(finalized)) {
      // The ledger stores ctime in whole seconds; block timestamps carry milliseconds.
      const match = blocks.find((b) => Math.floor(b.time.getTime() / 1000) === Math.floor(ct.getTime() / 1000));
      samples.push({
        ctime: ct.toISOString(), wallClockAtBuildStart: wallBefore.toISOString(), builtAt: builtAt.toISOString(),
        ctimeBehindWallClockS: (wallBefore - ct) / 1000,
        equalsBlockTimestamp: match ? { height: match.height } : null,
        newestBlockAtCheck: { height: blocks[0].height, time: blocks[0].time.toISOString() },
        blocksBehindNewest: match ? blocks[0].height - match.height : null,
      });
    }
    await sponsor.wallet.revert(finalized, 'measurement only');
    await sleep(7000);
  }
  await sponsor.stop(); await sink.stop();
  const out = { machine, samples, verdict: samples.every((s) => s.equalsBlockTimestamp) ? 'ctime is a block timestamp' : samples.some((s) => s.equalsBlockTimestamp) ? 'mixed' : 'ctime is not a block timestamp' };
  save('ctime', out); return out;
}

// ---------------------------------------------------------------------------------------
async function dustOnly(w) {
  // An unbound transaction with no parts; the wallet adds only a DUST spend to pay its own fee.
  // Transaction.fromParts builds an unproven transaction, so it goes through balanceUnprovenTransaction.
  const st = await w.state();
  const empty = ledger.Transaction.fromParts(LOCAL.networkId);
  const handle = WalletTransaction.adopt('Unproven', empty, st.activeProtocolVersion ?? st.protocolVersion?.dust);
  const recipe = await w.wallet.balanceUnprovenTransaction(handle, { ttl: new Date(Date.now() + 3_600_000), tokenKindsToBalance: ['dust'] });
  const signed = await w.wallet.signRecipe(recipe, (d) => w.keystore.signDataAsync(d));
  const t0 = performance.now();
  const finalized = await w.wallet.finalizeRecipe(signed);
  return { finalized, proveMs: performance.now() - t0 };
}

async function counterCalls(w, runs) {
  const { deployContract, submitCallTx } = await import('@midnightntwrk/midnight-js-contracts');
  const { sampleSigningKey } = await import('@midnightntwrk/midnight-js-protocol/v9/compact-runtime');
  const { CompiledContract } = await import('@midnightntwrk/midnight-js-protocol/v9/compact-js');
  const { indexerPublicDataProvider } = await import('@midnightntwrk/midnight-js-indexer-public-data-provider');
  const { httpClientProofProvider } = await import('@midnightntwrk/midnight-js-http-client-proof-provider');
  const { NodeZkConfigProvider } = await import('@midnightntwrk/midnight-js-node-zk-config-provider');
  const { levelPrivateStateProvider } = await import('@midnightntwrk/midnight-js-level-private-state-provider');
  const { createLedger9WalletProvider, createLedger9MidnightProvider } = await import('@midnightntwrk/midnight-js-types');
  const managed = path.join(here, 'contract/managed/counter');
  const mod = await import(path.join(managed, 'contract/index.js'));
  const compiledContract = CompiledContract.make('counter', mod.Contract).pipe(CompiledContract.withVacantWitnesses, CompiledContract.withCompiledFileAssets(managed));
  const zk = new NodeZkConfigProvider(managed);
  const prover = httpClientProofProvider({ url: LOCAL.proofServer, zkConfigProvider: zk });
  const circuitMs = [];
  const proofProvider = new Proxy(prover, { get(t, p, r) { if (p !== 'proveTx') return Reflect.get(t, p, r); return async (...a) => { const s = performance.now(); const x = await t.proveTx(...a); circuitMs.push(performance.now() - s); return x; }; } });
  const dustMs = [];
  const st0 = await w.state();
  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => w.coinPublicKey, getEncryptionPublicKey: () => w.encryptionPublicKey,
    balanceTx: async (handle, ttl) => {
      const tx = handle && typeof handle.deserialize === 'function' && typeof handle.era === 'string' ? handle.deserialize({ v9: ledger.Transaction }) : handle;
      const recipe = await w.wallet.balanceUnboundTransaction(WalletTransaction.adopt('Unbound', tx, (await w.state()).activeProtocolVersion ?? st0.activeProtocolVersion), { ttl: ttl ?? new Date(Date.now() + 3_600_000) });
      const signed = await w.wallet.signRecipe(recipe, (d) => w.keystore.signDataAsync(d));
      const s = performance.now(); const f = await w.wallet.finalizeRecipe(signed); dustMs.push(performance.now() - s);
      return toLedger(f);
    },
  });
  // midnight-js hands over LedgerTransaction handles; the facade wants the ledger transaction itself.
  const unwrap = (h) => (h && typeof h.deserialize === 'function' && typeof h.era === 'string' ? h.deserialize({ v9: ledger.Transaction }) : h);
  const midnightProvider = createLedger9MidnightProvider(async (finalized) => {
    try { return String(await w.wallet.submitTransaction(WalletTransaction.adopt('Finalized', unwrap(finalized), (await w.state()).activeProtocolVersion))); }
    catch (e) { console.error('submit failed:', String(e?.message ?? e).slice(0, 300), String(e?.cause?.message ?? '').slice(0, 300)); throw e; }
  });
  const providers = {
    privateStateProvider: levelPrivateStateProvider({ midnightDbName: path.join(here, '.state', 'counter'), privateStateStoreName: 'counter-ps', signingKeyStoreName: 'counter-sk', accountId: 'counter-local', privateStoragePasswordProvider: () => 'Local-devnet-only-Password-1!' }),
    publicDataProvider: indexerPublicDataProvider(LOCAL.indexerHttp, LOCAL.indexerWs),
    zkConfigProvider: zk, proofProvider, walletProvider, midnightProvider,
    config: { networkId: LOCAL.networkId, ttlSeconds: 3600 },
  };
  const deployed = await deployContract(providers, { compiledContract, signingKey: sampleSigningKey(), initialPrivateState: undefined });
  const address = deployed.deployTxData.public.contractAddress;
  circuitMs.length = 0; dustMs.length = 0;
  const totalMs = [];
  for (let i = 0; i < runs; i++) {
    await w.ready();
    const s = performance.now();
    await submitCallTx(providers, { compiledContract, contractAddress: address, circuitId: 'increment', args: [] });
    totalMs.push(performance.now() - s);
  }
  return { address, circuitMs, dustMs, totalMs };
}

async function prove() {
  const sponsor = await openWallet(SEEDS.sponsor); await sponsor.ready();
  const sink = await openWallet(SEEDS.sink);
  const g = await openWallet(GENESIS_SEED); await g.ready();
  const res = {};
  const time = async (name, f, owner) => {
    const ms = []; let error = null;
    for (let i = 0; i < RUNS; i++) {
      try {
        await owner.ready();
        const { finalized, proveMs } = await f();
        ms.push(proveMs);
        await owner.wallet.revert(finalized, 'measurement only');
      } catch (e) { error = `${String(e?.message ?? e).slice(0, 200)} | cause: ${String(e?.cause?.message ?? e?.cause ?? '').slice(0, 200)}`; break; }
    }
    res[name] = { ...(ms.length ? stats(ms) : {}), runs: ms, error };
    console.log(name, res[name].median ?? error);
  };
  await time('dustOnlySpend', () => dustOnly(sponsor), sponsor);
  await time('unshieldedTransfer', () => sponsor.buildTransfer('unshielded', NIGHT, [{ amount: 1n * STAR_PER_NIGHT, to: sink }]), sponsor);
  const shieldedColor = Object.keys((await g.state()).shielded?.balances ?? {})[0];
  await time('shieldedTransfer2Outputs', () => g.buildTransfer('shielded', shieldedColor, [{ amount: 1000n, to: sink }, { amount: 2000n, to: sponsor }]), g);
  try {
    const c = await counterCalls(sponsor, RUNS);
    res.contractCall = { circuit: stats(c.circuitMs), dustSpend: stats(c.dustMs), total: stats(c.totalMs), raw: c, note: 'circuit = counter.increment proof; dustSpend = the fee payment proof; total = build + both proofs + submit + wait for inclusion' };
    console.log('contractCall circuit', res.contractCall.circuit.median, 'dust', res.contractCall.dustSpend.median);
  } catch (e) { res.contractCall = { error: String(e?.message ?? e).slice(0, 300), cause: String(e?.cause?.message ?? e?.cause ?? '').slice(0, 400) }; console.log('contractCall error', res.contractCall); }
  await g.stop(); await sink.stop(); await sponsor.stop();
  const out = { machine, runs: RUNS, results: res, note: 'Proving time depends on the machine and proof server, not on the network.' };
  save('prove', out); return out;
}

// ---------------------------------------------------------------------------------------
async function inflight() {
  const sponsor = await openWallet(SEEDS.sponsor); await sponsor.ready();
  await until('all DUST coins back', async () => (await sponsor.dust()).dustCoins.length >= SIZES.length, 300_000);
  const sink = await openWallet(SEEDS.sink);
  const start = await sponsor.dust();
  const steps = [], built = [];
  for (let k = 1; k <= SIZES.length + 2; k++) {
    const before = await sponsor.dust();
    let outcome, error = null;
    try {
      const b = await dustOnly(sponsor);
      built.push(b.finalized); outcome = 'built';
    } catch (e) { outcome = 'refused'; error = String(e?.message ?? e).slice(0, 240); }
    const after = await sponsor.dust();
    const afterIds = new Set(after.coins.map((c) => c.id));
    const taken = before.coins.filter((c) => !afterIds.has(c.id));
    steps.push({ k, outcome, error, availableBefore: before.coins, availableAfter: after.coins, coinsTaken: taken, pendingDust: after.pendingDust, lifecycle: after.lifecycle });
    console.log(`build ${k}: ${outcome}; available ${before.coins.length} -> ${after.coins.length}; took ${taken.map((c) => `${c.id} (${c.dust.toFixed(3)} DUST; smallest available was ${Math.min(...before.coins.filter((x) => x.dust > 0).map((x) => x.dust)).toFixed(3)})`).join(', ') || 'none'}`, error ?? '');
  }
  // Submit everything built, together, and time inclusion (local devnet: informative only).
  const t0 = Date.now();
  const ids = await Promise.all(built.map((f) => sponsor.submit(f).catch((e) => `ERR ${String(e?.message ?? e).slice(0, 120)}`)));
  const included = await until('all included', async () => {
    const d = await gql(`{ ${ids.filter((x) => !x.startsWith('ERR')).map((id, i) => `t${i}: transactions(offset:{identifier:"${id}"}) { __typename ... on RegularTransaction { hash block { height timestamp } } }`).join(' ')} }`);
    const rows = Object.values(d).map((x) => x?.[0]);
    return rows.every((r) => r?.block) ? rows.map((r) => r.block) : undefined;
  }, 180_000, 500);
  const end = await sponsor.dust();
  await sink.stop(); await sponsor.stop();
  const out = { machine, startCoins: start.coins, steps, submitted: ids, includedIn: included, submitToAllIncludedS: (Date.now() - t0) / 1000, endCoins: end.coins };
  save('inflight', out); return out;
}

const phase = process.argv[2] ?? 'all';
if (phase === 'setup' || phase === 'all') await setup();
if (phase === 'ctime' || phase === 'all') await ctime();
if (phase === 'prove' || phase === 'all') await prove();
if (phase === 'inflight' || phase === 'all') await inflight();
process.exit(0);
