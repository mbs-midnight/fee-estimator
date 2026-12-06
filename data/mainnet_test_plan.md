# Mainnet test plan: cNIGHT UTXOs, in-flight concurrency, submit-to-inclusion latency

Status: **planned, not funded.** Written 2026-12-06. Nothing here has been run on mainnet.

## Questions

1. **Main question.** Does each registered cNIGHT UTXO on Cardano produce its own DUST coin
   on Midnight, so that a sponsor holding N cNIGHT UTXOs can have N transactions in
   flight?
2. **Submit-to-inclusion latency on mainnet,** and the full build → prove → submit →
   included loop.

What we already know:
- The docs say yes to Q1: "each cNIGHT UTXO created at a registered address gets one DUST
  UTXO on Midnight" (midnight-docs `docs/concepts/dust-architecture.mdx`, line 353).
- On a local devnet with Wallet SDK 2.0.1, one registered NIGHT UTXO is one DUST coin,
  and N coins allow N transactions in flight (`data/local_measurements.md`). That was
  native NIGHT on Midnight, not cNIGHT replayed from Cardano. This test closes that gap.

**Can the SDK build what the test needs?** Yes, both, checked on the local devnet:
- **A DUST-only spend:** balance an empty unproven transaction
  (`Transaction.fromParts(networkId)`) with `balanceUnprovenTransaction(..., {
  tokenKindsToBalance: ['dust'] })`. Five of these landed in one devnet block. It needs no
  NIGHT on Midnight, which matters while the cNIGHT → NIGHT bridge is off.
- **A minimal contract call we deploy ourselves:** a one-circuit counter (Compact 0.36.1)
  deployed and called 10 times with Midnight.js 5.0.2. Optional here, because the
  DUST-only spend answers both questions more cheaply.

**Toolchain for the mainnet run.** The devnet runs above used Compact 0.36.1 and
Midnight.js 5.0.2. Per the Dec 4 release, a contract deployed to mainnet must be compiled
with **Compact 0.37.0** and driven with **Midnight.js 6**, so the test contract is
recompiled and the script re-pinned before anything is funded, then re-checked on the
devnet with the same versions. The DUST-only spend uses only the wallet SDK and is
unaffected.

## What you'd fund

| Item | Amount | Why |
|---|---|---|
| cNIGHT | **60 cNIGHT** in **6 UTXOs of 10** | 6 DUST coins for the concurrency test. 10 NIGHT generates 7.1 DUST a day (cap 50 DUST), so each coin covers many 0.125 DUST fees within a day. |
| ADA, locked in the 6 cNIGHT UTXOs | about 9 ADA (about 1.5 ADA minimum each) | Cardano min-ADA per UTXO holding a token. Returned when the UTXOs are consolidated. |
| ADA, registration | about 2–3 ADA | Min-ADA in the registration UTXO at the mapping validator, plus the transaction fee. The UTXO part comes back on deregistration. |
| ADA, fees | about 1 ADA | The split transaction and slack. |
| **Total** | **60 cNIGHT (about $2.60 at $0.043) + about 15 ADA** | |

The test spends **DUST only, about 10 DUST at most**, and no NIGHT: the cNIGHT stays
yours. The ADA figures are estimates; your Cardano wallet will show the exact minimum-ADA
values.

## Steps for you (Cardano side; nothing here is automated)

1. Create a **dedicated** Cardano wallet (Lace or Eternl) used for nothing else. Note
   its stake address (`stake1…`).
2. Fund it with 60 cNIGHT and about 15 ADA.
3. **Midnight side:** I generate a dedicated Wallet SDK 2 seed, written to a git-ignored
   `.env.mainnet-test` and never printed, and give you its DUST address (`mn_dust1…`).
4. **Register:** use the cNIGHT DUST DApp (`https://midnight-dust-mainnet.nethermind.io/`,
   per the docs) to map the stake address to that DUST address. The docs say
   registration moves every cNIGHT UTXO in the wallet into one new UTXO, so do the split
   **after** registering.
5. **Split:** one Cardano transaction from the wallet to its own base address (same
   stake key) with 6 outputs of 10 cNIGHT each. Each new UTXO at the registered address
   should get its own DUST coin, which is the claim under test.
6. Wait about 2 hours, then check `dustGenerationStatus` for the stake address:
   `registered: true`, `nightBalance` = 60 cNIGHT. I'll run that check (1 indexer request).

## Test script (to be written as `scripts/mainnet-test/run.mjs`; same patterns as `scripts/devnet/`)

**Guards:**
- refuses unless the node reports `Midnight Mainnet`;
- hard limits of 60 transactions and 15 DUST per run;
- stops at the first rejection;
- a `--dry-run` that builds and proves without submitting.

**Preflight:** the wallet is synced, and it shows how many DUST coins the Midnight
wallet sees (the first answer to Q1, before anything is submitted).

**Q1, concurrency (3 rounds):**
- Build N + 1 DUST-only spends without submitting. Expect N built and the next one
  refused if each cNIGHT UTXO has its own coin.
- Submit the N together and record their inclusion blocks.
- Fewer coins than UTXOs would mean the cNIGHT UTXOs share DUST coins. That would change
  the page's concurrency advice for cNIGHT sponsors.
- About 3 × 6 × 0.125 = 2.3 DUST.

**Q2, latency (30 sequential DUST-only spends):** record for each:
- wall clock at build start;
- proving time;
- the submit call;
- `ctime`;
- the inclusion block's timestamp, and when the indexer first shows it.

That gives submit → inclusion, build → inclusion, and the wallet's sync lag, which
calibrates the mainnet `ctime` gap the weekly scan reports. About 30 × 0.125 =
3.8 DUST.

**Optional contract call:** deploy the counter (about 1–3 DUST) and make 10 calls (about
2 DUST), for the latency of a real call.

**Cost:**
- DUST: about 6 DUST without the contract call, about 11 with it.
- Indexer requests: roughly 200–400 per run (wallet sync plus per-transaction lookups).
- Blockfrost mainnet ends 2027-01-31, so run before then or with a replacement indexer.

**Results:**
- written to `data/mainnet_test_results.md`;
- the page's "Not yet measured: whether each cNIGHT UTXO … gets its own DUST coin" line
  is updated from them;
- the "seconds in flight" default can then move to a measured value.
