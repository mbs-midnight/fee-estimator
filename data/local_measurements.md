# Local measurements (2026-12-06)

Measured on a local ledger-9 devnet at mainnet's versions, without touching mainnet:
node 2.1.101, indexer 4.4.101, proof server 9.0.2 (default settings), Wallet SDK 2.0.1,
Midnight.js 5.0.2, Compact 0.36.1. Harness: `scripts/devnet/` (its own compose project,
ports and dependencies). Machine: Apple M4 Max, 16 cores, 64 GiB.

The page reads the condensed results from `src/local_measurements.json`
(`node scripts/devnet/export.mjs` regenerates it).

## Proving time (#5)

Wall time of the proving step (`finalizeRecipe`, or the contract proof provider's `proveTx`),
10 runs each, against the local proof server.

| Transaction | Median | p90 |
|---|---|---|
| DUST-only spend (fee payment alone) | 246 ms | 261 ms |
| Unshielded transfer (its DUST-spend proof) | 243 ms | 250 ms |
| 2-output shielded transfer (zswap + DUST-spend proofs) | 2,591 ms | 2,620 ms |
| Contract call: circuit proof (`counter.increment`, warm) | 72 ms | 79 ms |
| Contract call: DUST-spend proof | 248 ms | 254 ms |

**Proving time depends on the machine and the proof server, not on the network.** The
contract circuit here is a one-line counter; real circuits are larger. The first contract
proof of a process was slower (313 ms) while the prover loaded its keys.

On the devnet, a contract call took 18.0 s median (18.7 s p90) from build to the indexer
showing it in a block. That is mostly waiting for blocks (6 s each) and the indexer's
finality lag, not proving.

## In-flight concurrency on Wallet SDK 2.0.1 (#6)

A wallet with 5 registered NIGHT UTXOs had 5 DUST coins: one DUST coin per registered
NIGHT UTXO (the genesis wallet showed the same, 5 and 5). Building DUST-only spends
without submitting:

| Build | Result | Available coins before → after | Pending DUST |
|---|---|---|---|
| 1–5 | built | 5 → 4 → 3 → 2 → 1 → 0 | 1 → 5 |
| 6 | refused: "Insufficient Funds: could not balance dust" | 0 | 5 |

Submitted together, all 5 landed in the same block (height 134), 18.3 s after submission.

**Mechanism** (dust-wallet 5.1.0 and facade 5.0.1 source):
- Balancing a transaction books the DUST coin it spends into the DUST wallet's
  `pendingDust`, which removes the coin from `availableCoins`.
- The facade's transaction lifecycle service tracks the transaction as awaiting (balanced,
  finalized, submitted). The coin stays booked until a block spends it, the transaction's
  TTL passes, or it is reverted.
- A rejected submission releases the coin only when the rejection proves no block holds
  the transaction.
- So **a wallet can have as many transactions in flight as it has DUST coins, one per
  registered NIGHT UTXO.**

## Coin selection (#7)

`chooseCoin` (dust-wallet `v2/CoinsAndBalances.js`) sorts available coins by value,
ascending, skips empty ones, and takes the first. `selectDustInputs` adds coins until the
fee is covered. In the run above, every build took the smallest coin available (40.95,
then 46.54, 85.32, 164.68, 317.45 DUST), so a near-empty coin gets spent alongside a real
one.

## Proof server job capacity (#8)

`curl localhost:36300/ready` on proof server 9.0.2 with default settings:
`"jobCapacity":10`.

## How the SDK dates a DUST spend (`ctime`, for #4)

Wallet SDK 2.0.1 dates a DUST spend at **the timestamp of the newest synced block whose
DUST roots the wallet holds**, not at wall-clock time, unless the caller passes a time
(dust-wallet `RunningV2Variant.balanceTransactions`, `SpendTime`). The reason: the node
checks the spend's proof against the roots it recorded at that time.

Confirmed in 5 builds. Every `ctime` equaled a block timestamp (to the second; the
ledger stores `ctime` in whole seconds) and was 13.8–18.5 s behind wall-clock time at
build.

So on mainnet, "inclusion block time − DUST `ctime`" is **sync lag + build + prove +
submit + inclusion**: an upper bound on time in flight, not a measure of it. From 2,000
mainnet blocks (3,765,549–3,767,548), excluding failed transactions and the DUST-only
traffic:

| Type | Transactions | Median | p90 |
|---|---|---|---|
| Contract call | 1,239 | 36 s | 42 s |
| Contract call (fallible) | 236 | 24 s | 24 s |
| Shielded | 16 | 24 s | 24 s |
| Unshielded transfer | 13 | 24 s | 24 s |
| Call with event | 13 | 18 s | 24 s |
| Contract-to-contract call | 7 | 24 s | 36 s |

The weekly refresh computes this over its 6,000-block window (`ctimeGap` in
`data/mainnet_l9_summary.json`). The page's "seconds in flight" default stays 30 s,
labeled as an example.

## Reproduce

```bash
cd scripts/devnet
npm ci
docker compose -f compose.yml up -d        # node 39944, indexer 38088, proof server 36300
npm run compact                            # counter contract, Compact 0.36.1
node measure.mjs setup && node measure.mjs ctime && node measure.mjs prove && node measure.mjs inflight
node export.mjs                            # -> src/local_measurements.json
docker compose -f compose.yml down -v      # delete the chain
```
