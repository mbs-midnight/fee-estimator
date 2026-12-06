# NIGHT Estimator v3: ledger-9 update report

Branch `ledger9-update`, 2026-12-05. Not pushed, not deployed.

All parameters are read from live mainnet through the Blockfrost mainnet indexer
and decoded with `@midnightntwrk/ledger-v9` 1.0.2. The Midnight-hosted indexer
was retired on 2026-10-09 and now returns 410. Parameters are as of mainnet
block 3,758,107 (2026-12-05 23:22 UTC). Calibration data: 41,731 regular
transactions in blocks 3,740,181–3,758,180. Blockfrost usage for the whole update
was about 2,660 requests, all HTTP 200, with no retries.

## 1. Fees per preset, v3 vs now

DUST at price 10. "v3" uses the September presets (stagenet and ledger-8 sources,
v3 factors). "Now" uses mainnet sources at the current write-dominant factors.
"Charged" is the fee mainnet charged the source transaction. The last column
re-prices the new preset with the block-usage-dominant factors of 8–22 November.

| Preset | v3 | Now | Charged | Now / v3 | Block-usage regime |
|---|---|---|---|---|---|
| transfer_guaranteed | 0.2607 | 0.2609 | 0.2609 | 1.00× | 0.1456 |
| call_light | 0.2003 | 0.2029 | 0.2029 | 1.01× | 0.2025 |
| call_typical | 0.4006 | 0.2688 | 0.2688 | 0.67× | 0.3419 |
| call_heavy_state | 2.8160 | 3.4920 | 3.4920 | 1.24× | 1.1909 |
| shielded_transfer_2 | 1.6342 | 0.6704 | 0.6704 | 0.41× | 0.8252 |
| deploy | 11.2729 | 10.6914 | 10.6914 | 0.95× | 3.1784 |
| call_c2c (new) | — | 0.0816 | 0.0816 | — | 0.2885 |
| call_event (new) | — | 0.2129 | 0.2128 | — | 0.2179 |
| call_mainnet | 0.2008 | folded into call_light | | | |
| transfer_fallible | 0.5474 | not measured yet | | | |
| batch_payout_40 | 7.5718 | not measured yet | | | |
| dust_registration | 0.2887 | not measured yet | | | |

- **call_mainnet:** on mainnet the busiest call family is also the cheapest, so both presets chose the same transaction.
- **Not measured yet:** no ledger-9 mainnet example exists. `scripts/preprod/README.md` has the plan to build these three on preprod.

**Why the outliers moved.** All three are **source shape changes, not
pricing changes**. Priced at the new factors, each old source transaction lands
within 0.1% of its v3 fee.

| Preset | What changed |
|---|---|
| `call_typical` | stagenet median (9,645 B, 696 B written) replaced by mainnet median `leave` (12,888 B, 410 B written); write term 0.318 → 0.187 DUST |
| `call_heavy_state` | 5,942 B written before, 7,431 B now (`mintShadow`) |
| `shielded_transfer_2` | 71.6 KB stagenet user-token transfer (2,528 B written) replaced by a 30.8 KB mainnet one (1 input, 2 outputs, fallible offer; 1,024 B written) |

The v3 fractions came from the pre-9.1 cost model on stagenet, and their raw
bytes weren't kept. For those sources, a cost-model change can't be fully
separated from a shape change.

## 2. Fee formula: no change needed

- **Source** (ledger-9 branch, b3a2d07): `Transaction::fees` is `overall_cost(normalize(cost()))`
  (`ledger/src/structure.rs:2290`). The 9.1.0.1 per-segment write pricing lives
  inside `application_cost` (`structure.rs:2486`): each segment's written bytes are
  netted against its own deletions before the segments are summed. `overall_cost`
  (`base-crypto/src/cost_model.rs:408`) is linear in writes, so `feeDust()` applied
  to `tx.cost()` needs no per-segment term.
- **Data:** for all 41,731 transactions, `feeDust()` on the cost fractions equals
  `Transaction.fees(parentParams)` to within 2 SPECK (rounding). That includes
  2,187 transactions whose fallible segment both writes and deletes.
  `Transaction.fees()` equals the charged fee for 40,866; the rest are at most
  0.026% apart. Those are fallible calls charged slightly less, probably because the node prices
  verifier keys at their real size from state; not verified.
- **Limit:** no mainnet transaction could tell per-segment from pooled netting.
  That needs a segment whose deletions exceed its writes alongside another
  segment that nets positive, and none occurred.
- **The fallible segment no longer doubles the write cost.** The same entry point
  (`leave`, 367 guaranteed vs 377 fallible calls) writes the same bytes and costs
  0.996× in the fallible segment. Mainnet has no fallible transfers to compare.

## 3. Fee regimes

- **The price** was at `min_block_price` (10) in all 1,031 samples, one every
  400 blocks since the upgrade. In the scanned blocks it rose above the floor in
  3 blocks (5 transactions), peaking at 10.059.
- **The factors** sit at the `cost_dimension_min_ratio` (0.25) clamp: the dominant
  dimension at 16/7, the others at 4/7. Which dimension dominates has changed:

| Period | Dominant | Note |
|---|---|---|
| 2026-11-06 20:51 – 11-08 ~10:00 | write, mostly | settling after the upgrade; off the clamp |
| 2026-11-08 11:11 – 11-22 05:05 | **block usage** | 482 samples, 247 exactly at the clamp |
| 2026-11-22 05:05 – now | **write** | 493 samples, 289 exactly at the clamp, the rest within a few % |

Both regimes are stored in `presets.json` with their dates. The page defaults
to the current regime and offers a toggle. Write-heavy shapes (deploy,
heavy-state call) cost about 3× more in the write regime (3.4× and 2.9×). Block-space-heavy shapes
cost more in the block regime. The 2×–10× price scenarios scale the price only;
the page says so.

## 4. DUST-spend-only traffic

These are transactions whose only content is one intent with one DUST spend:
76% of regular transactions in the scanned window. Read-only probe:
`scripts/dust_only_probe.mjs`, 208 requests; details in `data/dust_only_traffic.json`.

- **Started** between ~09:00 and 12:29 UTC on 2026-11-21 (first seen at block
  3,552,145; absent in every earlier sample).
- **Rate:** ramped from 0.1 per block to ~2 per block by 1 December. Over
  18,000 blocks: none in 4,377 blocks, 2 in 9,193, 3 in 3,499.
- **Fingerprint:** always 1 intent in segment 1 and 1 DUST spend; 3,283–3,285 B;
  ~0.125 DUST each. `v_fee` is exactly fee × 1.0459² (`feesWithMargin(params, 2)`;
  the wallet SDK examples use 5). TTL is ctime + 78–83 s (the facade default is
  1 h). All SUCCESS. Nullifiers never repeat, which they can't by construction;
  no attempt was made to link spends.
- **One source?** Consistent with a single source, or many copies of one program:
  identical structure, the same non-default margin and TTL, a steady scheduled rate.
- **Ours?** Not from this workspace as far as the code shows. `load-test` pins
  Wallet SDK 1.1.0, which can't transact on ledger 9, and no other tool in the
  workspace is configured to submit to public mainnet.
- **Regime flip:** the traffic appears about 17 h before the 22 November flip to
  write-dominant. Each transaction uses 0.45% of the block write limit and 0.32%
  of the size limit, while other traffic fell from ~6 to ~1 per block. Plausibly
  a contributor; not established.

## 5. Parameter changes and corrections to the brief

- **c→m bridge fee:** governance moved `cardano_to_midnight_bridge_fee_basis_points`
  from 100 (genesis) to **500**. It's left out of the model; the bridge is still off.
- **Ledger-9 boundary:** block **3,346,139** (2026-11-06 20:51:24 UTC), not
  1,623,186. Both the v9 decoder and `protocolVersion` (1000300 → 2001100)
  change there.
- **Indexer:** the Foundation mainnet indexer and RPC are retired, so Blockfrost
  is the only public mainnet indexer.
- **Factors:** not "drifting". Pinned at the clamp, with one change of dominant
  dimension.
- **Block limits:** 2 s / 2 s / 1,000,000 B / 50,000 B / 50,000,000 B,
  unchanged from v3 and not the spec's starting values.
- **DUST parameters:** unchanged. `time_to_cap` is 604,815 s (the ledger rounds up).
- **Decoder quirk:** in ledger-v9 1.0.2 the Debug print omits `read_time` from
  `block_limits`. The ported scripts read limits with `normalizeFullness` instead
  of by regex.

## 6. Open items

> **Update 2026-12-06:**
> - **Item 2 (per-UTXO concurrency on SDK 2):** measured on a local devnet with SDK 2.0.1.
>   One DUST coin per registered NIGHT UTXO, and N coins allow N transactions in flight
>   (`data/local_measurements.md`). Whether each **cNIGHT** UTXO on Cardano gets its own
>   coin still needs mainnet: `data/mainnet_test_plan.md`.
> - **Item 4 (proving-time help text):** re-measured locally on proof server 9.0.2.
> - **Item 5:** `CAPACITY_CEILING.html` moved to `data/archive/` with a "not current"
>   banner.
> - **Item 1 (preprod presets):** still deferred.
> - **Item 3 (v1 site):** unchanged.


1. **Preprod presets** (`dust_registration`, `transfer_fallible`,
   `batch_payout_40`): deferred. They need a Blockfrost preprod project ID, a
   dedicated wallet seed in `.env.preprod`, and 5+ tNIGHT UTXOs (4 registered,
   1 unregistered and aged). Plan and commands are in `scripts/preprod/README.md`.
2. **Per-UTXO concurrency on Wallet SDK 2.** v3's claim (in-flight = NIGHT UTXO
   count) was verified on stagenet on 2026-09-11 with SDK 1.x through
   `CoreWallet.pendingDust`. SDK 2 replaces `FacadeState.pending` with
   `facade.transactionLifecycleService`, so it needs re-checking on preprod with
   the same wallet as item 1: pre-prove N transactions from a wallet with N DUST
   UTXOs before submitting any. The page now says "not yet re-verified on
   Wallet SDK 2".
3. **night-estimator.vercel.app still serves v1.** Checked 2026-12-05: the title
   is "DUST Budget Calculator — Midnight", and the bundle has v1's 0.30 DUST fee
   and congestion levels. v1 is wrong on fees, block size and DUST modeling.
   Either point the domain at this build or add a "superseded" banner linking
   to it. Your decision; nothing deployed.
4. **Proving-time help text** cites stagenet timings from before proof server
   9.0 (default job capacity is now 10). It's labeled as such on the page but
   not re-measured.
5. **CAPACITY_CEILING.html** in this repo, and `../load-test` capacity work,
   likely carry ledger-8 assumptions. Out of scope here.

## Files

| Path | What |
|---|---|
| `data/mainnet_params.json` | live parameters, boundary, regime statement |
| `data/mainnet_param_history.json` | 1,031 samples since the upgrade |
| `data/mainnet_l9_summary.json` | scan counts and fee deltas |
| `data/mainnet_l9_cited.jsonl` | the rows the presets cite |
| `data/dust_only_traffic.json` | DUST-spend-only findings |
| `data/archive/` | v3's ledger-8 and stagenet data and its presets |
| `data/scan/` (git-ignored) | full scan |
