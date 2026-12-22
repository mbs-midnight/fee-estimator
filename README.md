# NIGHT Estimator

How much NIGHT does a DApp have to hold to sponsor its users' DUST fees
indefinitely? This is the third version of the estimator, recalibrated on
ledger-9 mainnet.

**Live:** https://night-fee-estimator.vercel.app
(night-estimator.vercel.app and dust-fee-estimator.vercel.app redirect here).

> **Version stamp.** Ledger 9 (9.1.0.x), decoded with `@midnightntwrk/ledger-v9`
> 1.0.2. Parameters as of mainnet block 3,758,107 (5 December 2026): price at
> `min_block_price` (10); factors at the `cost_dimension_min_ratio` clamp, write
> dominant since 22 November 2026. Governance can change any of these
> parameters. `data/mainnet_params.json` has the full dump.

Predecessors: v1 (May 2026, github.com/mbs-midnight/night-estimator, archived), and the September
Compact benchmarks and indexer probe.

## Run

```bash
npm install
npm test           # every preset's modeled fee vs what mainnet charged (2.5% bar; all match to 0.0001%)
npm run dev        # http://localhost:5173
npm run build      # dist/ for Vercel or any static host
```

## For AI assistants

Start at [`/sizing.md`](https://night-fee-estimator.vercel.app/sizing.md): its
first section says what to ask the developer, the defaults to use, the API call to
make and what the answer must include. Then call the API, which runs the same code
as the page. Its full contract, types, units and defaults included, is
[`/openapi.json`](https://night-fee-estimator.vercel.app/openapi.json). The same call is an MCP tool,
`estimate_night`, at `https://night-fee-estimator.vercel.app/mcp` (setup:
[`packages/mcp-stdio`](packages/mcp-stdio#readme)). Example:

```
GET https://night-fee-estimator.vercel.app/api/estimate?tx=call_light:300&tx=shielded_transfer_2:200&peakTxPerHour=600&peakHours=3&peakCountPerDay=1/14&peakDayTx=5000
```

`tx=<type>:<per day>` is required and repeats, one per transaction type (the ids in
`src/presets.json`); without it the API answers 400 and says to ask the user.
`peakTxPerHour`, `peakHours`, `peakCountPerDay` (a fraction
such as `1/14` works), `peakDayTx`, `inflightSeconds`, `utxoCountPerWallet`,
`bufferPct`, `priceMultiple` and `regime` are optional, with the page's defaults.
The old names `peakPerHour`, `peaksPerDay` and `utxosPerWallet` are still read. If
`peakTxPerHour` is left out and the default peak (300/h for 2 h) is more than the
daily total, the API uses a third of the day's transactions as the peak and says
so in `notes`. Every numeric field's name says its unit (`…Night`, `…Dust`,
`…Tx`, `…Seconds`, `…Hours`, `…Days`, `…Pct`, `…Count`, `…PerFullBlock`); sizing.md has the full field
table. The JSON has
the recommended NIGHT, what sized it, the daily DUST burn, the fee per
transaction type, wallets × UTXOs, warnings, the inputs as interpreted, the
parameters with their as-of block and date, the model version and a `pageUrl`
that opens the page with the same inputs. No auth, CORS open, cached 5 minutes.
`api/estimate.js` imports `src/estimate.js`, `src/model.js` and the two JSON
files; a test checks the API against `budget()` over 1,000+ inputs.

The page reads and writes the same parameters in its own URL, so any state of
it is a shareable link.

## For crawlers

The build (`npm run build`) pre-renders the page's first frame into
`index.html`, so a fetcher that doesn't run JavaScript sees the explainer, the
parameters with their date and the fee table; the app then hydrates it. It also
writes, from the same `params.json`, `presets.json` and `src/model.js`:

- `/llms.txt`: what the tool is, with links to the files below.
- `/sizing.md`: the sizing method, formulas with units, the current parameters
  and a worked example (`src/sizing.js`; a test checks the example against
  `budget()`).
- `/params.json`, `/presets.json`: the current parameters and transaction shapes,
  served with `Access-Control-Allow-Origin: *` and a 5-minute cache. The daily
  and weekly refreshes update them.

## Data

The scripts read mainnet through an indexer; see **Data source** below. For local
runs, put the same variables the workflow uses in `.env.mainnet` (git-ignored):
`INDEXER_URL`, and `INDEXER_AUTH_HEADER` / `INDEXER_AUTH_VALUE` if the indexer
needs an auth header.

```bash
npm run preflight          # ~6 requests: endpoint, schema, ledger-v9 decode of the tip and of a recent tx
npm run netparams          # live ledgerParameters -> data/mainnet_params.json (add -- --boundary to find the ledger-9 boundary)
npm run param-history      # one sample every 400 blocks since the upgrade -> data/mainnet_param_history.json
npm run scan -- FROM TO    # cost every tx in a block range -> data/scan/ (resumable, git-ignored)
npm run analyze            # merge, drop FAILURE, report -> data/mainnet_l9_summary.json
npm run presets            # -> src/presets.json, data/mainnet_l9_cited.jsonl
```

Each scanned transaction gets three fees: what the chain charged (the indexer's
fee, taken from applying the transaction to the ledger), `Transaction.fees()` at
its parent block's parameters, and `feeDust()` from `src/model.js` on the cost
fractions. Over blocks 3,740,181–3,758,180: model vs `fees()` within 2 SPECK
everywhere; `fees()` vs charged identical for 40,866 of 41,731, at most 0.026%
apart for the rest.

Each preset is one real mainnet transaction, the median-fee member of a family,
stored as five fractions of the block limits plus the price and factors it was
charged at. The fee is never stored; `src/model.js` computes it at run time, so
the price scenario re-prices every preset consistently.

### DUST generation check

`scripts/verify_dust_generation.mjs` checks mainnet's DUST generation rate
against the parameter by sampling real registered cNIGHT holders' DUST
capacity every hour for 24 hours (one indexer request per sample; Cardano
reads go to Koios, keyless):

```bash
node --env-file=.env.mainnet scripts/verify_dust_generation.mjs discover   # pick 3-5 addresses -> data/scan/dustgen/picked.json
node --env-file=.env.mainnet scripts/verify_dust_generation.mjs sample >> data/scan/dustgen/sample.log 2>&1; node scripts/verify_dust_generation.mjs report
```

The second line is also the **restart command**: each sample is appended to
`data/scan/dustgen/samples.jsonl` as it's taken, and a restarted sampler
continues from those samples until 24 h after the first one (a lock stops a
second sampler running at once). The report tolerates gaps: each address's rate
is taken from its first and last valid samples, and the drop rules (cNIGHT moved
on Cardano, capacity reached the cap or fell, NIGHT balance changed) cover the
whole span. It writes `data/dust_generation_check.json`.

**Never reuse the first run's command, which began with
`rm -f data/scan/dustgen/samples.jsonl`:** it deletes the saved samples.

## Automatic refresh

`.github/workflows/refresh.yml` keeps the data current. Nothing reaches `main`
(and so production) unless the run succeeds and `npm test` and `npm run build`
pass on the new data.

| | When | What | Commits when |
|---|---|---|---|
| daily | Tue–Sun 05:17 UTC | schema preflight; tip parameters and protocolVersion (upgrade check); 24 parameter samples across the last day | a governance parameter changes, the dominant resource changes, the factors settle or unsettle, or the day's median price moves > 1% |
| weekly | Mon 05:17 UTC | the daily check, then a 6,000-block rescan, gated: modeled vs `Transaction.fees` ≤ 10 SPECK; exact vs charged p99 < 0.1%, max < 0.5%; ≥ 300 transactions excluding DUST-spend-only ones; no decode errors | an updatable preset's fee moves > 2%, or a preset switches between measured and carried forward |
| keepalive | 1st of the month, 06:17 UTC | commits `data/keepalive.json` to `main`, because GitHub disables schedules in public repos after 60 days without activity | always; `vercel.json` skips the deploy when that is the only file changed |

Each preset is pinned to a **family**: contract address + entry point for calls
(`call:<address>/<entryPoint>`, several joined by `+` for contract-to-contract
calls), or a shape key otherwise (`transfer:1in-2out:guaranteed`,
`shielded:1in-2out:fallible`, `deploy`). Weekly, a preset updates only from its
own family:

- **At or above the preset's threshold in the window:** 50 transactions, or 5
  for families that are rare by nature (median under 50 per 6,000 blocks in the
  calibration scans: transfer, shielded transfer, contract-to-contract call,
  event call, deploy). The family must pass the same fee checks on its own rows
  (the per-family gate). Its median-fee transaction replaces the preset if the
  fee, at the same price and factors, moves more than 2%.
- **Below the threshold:** the preset keeps its shape (the five cost fractions)
  and original source block and date, and is marked *carried forward*. Its fee
  is still computed at today's parameters; the page says "shape measured
  *date*, priced today".
- **Missing** means zero transactions, not merely below the threshold. After 3
  weekly runs in a row with zero, an issue opens ("Preset family missing"). The
  preset is never swapped automatically.

The missing-run counts live in `preset_state.json` on the heartbeat branch, so
counting doesn't cause commits.

Every run pushes `last_checked.json` to the orphan `heartbeat` branch. The page
fetches it from `raw.githubusercontent.com` (no indexer calls from the browser)
for its "data as of" stamp and banners:

| Heartbeat status | Banner |
|---|---|
| `source_unavailable` (DNS, 401/403/404/410, repeated 5xx/429, non-JSON) | at once: the data source went offline on *date*; figures are from *date* |
| `schema_mismatch` (GraphQL validation errors, missing types) | at once |
| `upgrade_detected` (parameters don't decode, or protocolVersion changed) | at once: Midnight's network was upgraded (protocol version *n*) around *date*; figures are from *date* |
| `gate_failed`, anything else | only once the last good check is more than 3 days old |

Each failure class opens (or comments on) one issue labeled `refresh`, assigned
to `mbs-midnight` when it opens (`REFRESH_ASSIGNEE` overrides) so that it and
every later comment notify someone; source,
schema and gate issues close themselves on the next good run. From 2027-01-20,
while `INDEXER_URL` still points at the current provider, each run also updates
a reminder issue: that provider shuts down on 2027-01-31. Each run's summary
lists its indexer requests: about 5 for a daily run and 765 for a weekly one,
~3,450 a month.

### Accepting a network upgrade

`upgrade_detected` stops every refresh until someone accepts the new protocol
version, and its issue does not close itself. A protocolVersion change is a
runtime upgrade; it need not change the ledger or the fees.

1. Find the release: protocolVersion is the runtime's `spec_version`
   (2001300 = node 2.1.300, see midnight-node's releases). Read its notes and
   the notes of any ledger version it ships for changes to fees, ledger
   parameters, DUST generation or the cost model. Find the first block on the
   new version (binary search on `block { protocolVersion }`).
2. If the ledger version changed, bump `@midnightntwrk/ledger-v*` in
   `package.json` to the one the node ships.
3. Check with data: `npm run scan` on 6,000 blocks from the first upgraded
   block, then `npm run analyze`; the weekly gate must pass (`gate()` in
   `scripts/refresh/lib.mjs`). If DUST generation could be affected, run
   `scripts/verify_dust_generation.mjs` (at least 6 h of samples).
4. Accept: `npm run netparams -- --boundary`, then
   `node --env-file=.env.mainnet scripts/refresh/run.mjs daily --force`, which
   rewrites `data/mainnet_params.json` (the protocolVersion baseline),
   `data/regimes.json` and `src/params.json`. Restore
   `data/mainnet_l9_summary.json` if `analyze` changed it, run `npm test`, and
   open a PR that closes the issue.

If step 1 or 3 shows a change to fees or generation, stop: the model or the
presets need work first.

## Data source

The refresh and scan scripts need an indexer that serves the **Midnight indexer
v4 GraphQL schema** for **ledger-9 mainnet**. Nothing in the scripts is tied to
a provider. To switch, change repository settings only:

| Setting | Kind | Value |
|---|---|---|
| `INDEXER_URL` | secret | the GraphQL endpoint (keep tokens out of the URL if the provider accepts a header) |
| `INDEXER_AUTH_HEADER` | variable | the auth header's name, if the indexer needs one; leave unset otherwise |
| `INDEXER_AUTH_VALUE` | secret | that header's value |

The indexer must serve: `Query.block(offset: BlockOffset)` with
`BlockOffset.height`; `Block { height hash timestamp protocolVersion
ledgerParameters transactions }`; `RegularTransaction { hash fee raw
transactionResult contractActions }`; `TransactionResult.status` with
`SUCCESS`, `PARTIAL_SUCCESS`, `FAILURE`. Its `ledgerParameters` and `raw` must
deserialize with the `@midnightntwrk/ledger-v9` version in `package.json`, and
`fee` must be the fee the ledger charged. `scripts/refresh/schema.mjs` checks the
schema part in one request and fails as `schema_mismatch`, naming what's missing.

To test a new source before relying on it:

1. Set the secrets and variable above.
2. Actions → refresh → Run workflow, with mode `daily` and **dry run** checked
   (the default). A dry run writes the heartbeat only to `heartbeat-test`,
   commits nothing, and opens or closes no issues. It reports everything,
   including what a real run would have committed, in the run summary. The
   live page and `main` are untouched.
3. Check the summary: source host, tip height, request count, and no failure
   class. Then run `weekly` the same way (dry run) to exercise the scan, the
   gate and the per-family preset rules (about 760 requests).
4. Once both pass, the next scheduled run uses the new source for real.
   Scheduled runs are never dry runs and always write the real `heartbeat`.

Locally: put the same three values in `.env.mainnet` and run `npm run preflight`
or `node --env-file=.env.mainnet scripts/refresh/run.mjs daily` (it writes only
if something material changed; `git diff` shows what).

## The model

Fee, from `base-crypto/src/cost_model.rs` (`FeePrices::overall_cost`) on the
`ledger-9` branch:

```
fee_DUST = overall_price × ( max(f_read·read, f_compute·compute, f_size·size)
                            + f_write·(bytes_written + bytes_churned) )
```

with every cost a fraction of its block limit (2.000 s, 2.000 s, 1,000,000 B,
50,000 B, 50,000,000 B). Ledger 9.1.0.1 nets each segment's writes against its
own deletions, but it does so inside `Transaction::cost()`, before segments are
summed, so the formula above applied to `cost()` is exact.

The four factors average 1 and sit at the `cost_dimension_min_ratio` clamp
(0.25): whichever dimension the network is filling is priced at 4× the others,
16/7 against 4/7. That has been state writes since 22 November 2026, and was
block space from 8 to 22 November. The page lets you switch between the two.

DUST, from `ledger/src/dust.rs`: one NIGHT backs 5 DUST of capacity and
generates 8,267 SPECK per STAR per second, i.e. 0.7143 DUST per NIGHT per day;
an empty reservoir fills in 604,815 s (7.0 days). Generation stops at the cap and
resumes when DUST is spent, so **NIGHT held × 0.7143 is the most DUST a sponsor
can burn per day forever.** The infinite-runway holding is `daily_burn / 0.7143`,
plus a buffer. A full reservoir additionally absorbs peaks above the generation rate.

Peaks are part of the daily total. One cycle runs from one peak to the next: by
default the peak hours run at the peak rate and the rest of the cycle at one even
rate. The optional **transactions on a peak day** input describes activity that
stays high for the rest of the day around the peak: that day carries the number
entered, and the rest of the cycle what's left. The holding is the largest of
four amounts, times (1 + buffer): the equilibrium; enough to refill between
peaks; a full reservoir that lasts the peak; and a full reservoir that lasts
every stretch of the cycle, the whole peak day included, counting its generation
meanwhile (`nightForCycle` in `src/model.js`). The page shows which one binds.
Peak transactions per hour sets only the concurrency. A test simulates the
reservoir in half-hour steps across a sweep of inputs and checks it never goes
negative at the recommended holding.

Price, from `price_adjustment_function`: after each block the price is multiplied
by `1 + logit(u)/a`, `a` = 100, `u` clamped to [0.01, 0.99]. Neutral at 50% full,
+4.60% per block at 99%, −4.60% at 1%. No ceiling; floored at `min_block_price`.
The 2×–10× scenarios scale the price only. The factors are already at their 4×
limit (`update_from_fullness`, `cost_model.rs:384–400`: every factor is raised to
at least `min_ratio` × the largest, then all four are rescaled to average 1), so
more of the same traffic raises only the price. Fees move beyond these scenarios
only if the network starts filling a different resource.

## What the estimator says

- **Mainnet sponsorship costs real DUST.** Mainnet has run ledger 9 since
  6 November 2026 (block 3,346,139) and has sat at or within 1% of the floor price of 10 since.
  A typical contract call costs about 0.27 DUST.
- **The fallible segment costs the same as the guaranteed one.** On mainnet the
  same entry point costs the same in either segment (`leave`: identical bytes
  written, 0.996×). Mainnet has no fallible-segment transfers to compare
  directly.
- **Concurrency is UTXO count, not wallet count.** Wallet SDK 2 books the DUST
  coin a transaction spends from the moment it's built (its transaction
  lifecycle service tracks it) until a block spends it, its TTL passes or it's
  reverted, so a wallet can have as many transactions in flight as it has DUST
  coins. One DUST coin per NIGHT UTXO, and per cNIGHT UTXO on Cardano, comes
  from the Midnight docs ([Manage DUST](https://docs.midnight.network/guides/manage-dust#dust-from-night-held-on-cardano)),
  not from a measurement. The in-flight mechanics were measured with SDK 2.0.1
  on a local devnet with native NIGHT (`data/local_measurements.md`), not yet on
  mainnet with cNIGHT (`data/mainnet_test_plan.md`).

## Holding NIGHT for DUST

NIGHT generates DUST only once registered. cNIGHT on Cardano registers on
Cardano. NIGHT held on Midnight needs a `registerNightUtxosForDustGeneration`
transaction. The cNIGHT to Midnight NIGHT bridge has shipped but is switched off
until governance enables it.

## Limits

Ledger-level costs only. Proving time, proof-server capacity and mempool ingest
are not modeled beyond the "seconds in flight" input (30 s is an example). Its
help text cites proving times measured locally (`data/local_measurements.md`);
they depend on the machine, not the network. DUST registration, fallible
transfers and batch payouts have no ledger-9 mainnet example yet and are not
among the presets.

## Local measurements

`scripts/devnet/` runs a local ledger-9 devnet at mainnet's versions (node
2.1.101, indexer 4.4.101, proof server 9.0.2) and measures, without touching
mainnet: proving time, in-flight concurrency and coin selection on Wallet SDK
2.0.1, and how the SDK dates a DUST spend. Results and how to reproduce them:
`data/local_measurements.md`.

## Changelog

- **`tx` is required by the API and the MCP tool (December 2026).** There's no
  sensible default volume, so the default mix (1,000 typical calls and 200
  transfers a day) no longer stands in for a missing answer. `GET /api/estimate`
  without `tx` answers 400: "tx is required: ask the user which transaction
  types their app sends and how many of each per day…".
  - **MCP:** `estimate_night` without `tx` (or with an empty list) returns that
    same message as a tool error.
  - **Schemas:** `tx` is `required` with no `default` in the tool's input schema
    and in `openapi.json`.
  - **Page:** only the page keeps its default mix. Its "estimate API" footer
    link always carries the mix.
- **MCP server (December 2026).** One tool, `estimate_night`, whose inputs are
  the API's parameters with the same names, units and defaults. Its input schema
  is built from the same parameter objects as `/openapi.json`, and its
  description from `sizing.md`'s guide (when to use it, what to ask first).
  - **Remote:** `https://night-fee-estimator.vercel.app/mcp` (`api/mcp.js`):
    streamable HTTP, stateless, read-only, no auth. It runs `answer()` directly,
    the code behind `/api/estimate`, with no HTTP hop.
  - **Local:** `packages/mcp-stdio`, the npm package `night-estimator-mcp` (not
    published yet). It speaks stdio and calls the public API, reading the tool
    definition from `/mcp-tool.json`.
  - **Registry:** `packages/mcp-stdio/server.json` is the MCP Registry entry.
  - **Tests:** a real MCP client drives both. Over a 62-input sweep (every
    status), the tool's answer equals `/api/estimate`'s, and the tool's schema
    equals `openapi.json`'s parameters.
- **OpenAPI description and ready-made calls (December 2026).**
  [`/openapi.json`](https://night-fee-estimator.vercel.app/openapi.json) (OpenAPI
  3.1) is generated at build time from the same parameter and response
  definitions as the API and `sizing.md`: every query parameter with its type,
  unit, default and description (the old names marked deprecated), the 200, 400
  and 422 schemas with units in the descriptions, and one example per
  transaction type. `sizing.md` gains a "Ready-made calls" list: one URL per
  transaction type at a typical daily volume, a mix and a peak day, each with
  today's answer; the OpenAPI examples are the same calls. Linked from
  `llms.txt`, `sizing.md` and the page footer. Tests check that the spec
  validates, that its parameters are exactly what the API reads, and that its
  schemas describe exactly the fields a sweep of real responses returns.
- **Deploy presets split by size (December 2026).** Deploys cluster by the
  contract's initial state (bytes written), so one median swung with whichever
  contracts landed in a weekly window (10.69 -> 2.03 DUST on 2026-12-07, from 5
  deploys). The single `deploy` preset is now three fixed references, each the
  real mainnet deploy closest to its cluster's mean: `deploy_small` (~4.4 KB,
  ~2.0 DUST), `deploy_medium` (~23.5 KB, ~10.9 DUST) and `deploy_large` (~31.3 KB,
  ~14.5 DUST), built by `scripts/deploy_reference.mjs` from
  `data/deploys_l9.jsonl`. The weekly refresh leaves them alone. **`deploy` is
  kept as an alias for `deploy_medium`**: `tx=deploy:N` in links and API calls
  still works (and is written back as `deploy_medium`).
- **Weekly refresh: thin families can't swing a preset (December 2026).** A
  family with fewer than 20 transactions in the window whose median would move a
  preset's fee by more than 25% is held: the preset keeps its value and a "Large
  swing on a thin family" issue lists the samples for a person to decide.

- **API version 2 (December 2026).** Every numeric field in `/api/estimate`'s
  response names its unit, so a reader can't take `constraints.dailyBurn` (NIGHT
  needed) for DUST burned per day. Renamed: `constraints.dailyBurn`,
  `peakRefill`, `peakReservoir`, `peakDay`, `largest` → `nightForDailyBurn`,
  `nightForPeakRefill`, `nightForPeakReservoir`, `nightForPeakDay`,
  `nightLargestConstraint`; `transactionsPerDay` → `txPerDay`;
  `feePerTransaction[].perDay` and `inputs.tx[].perDay` → `txPerDay`;
  `wallets.inFlightAtPeak`, `wallets`, `utxosPerWallet`, `totalUtxos` →
  `txInFlightAtPeak`, `walletCount`, `utxoCountPerWallet`, `utxoCount`;
  `parameters.overallPrice`, `minBlockPrice`, `priceUsed` →
  `overallPriceDustPerFullBlock`, `minBlockPriceDustPerFullBlock`,
  `priceUsedDustPerFullBlock` (a transaction pays the price × the fraction of a
  block it uses); `reservoir.runwayDaysWithoutGeneration` keeps its name and unit
  (days);
  `parameters.dust.capPerNight`, `generationPerNightPerDay` → `dustCapPerNight`,
  `dustPerNightPerDay`. Query parameters `peakPerHour`, `peaksPerDay`,
  `utxosPerWallet` → `peakTxPerHour`, `peakCountPerDay`, `utxoCountPerWallet`; the
  old names are still read (they are in shared links) but no longer written. The
  response now carries `apiVersion` (`"2"`). No old response names are kept: the
  API was a day old. The model didn't change (`modelVersion` 3.1.0).
- **API version 1 (December 2026).** `/api/estimate` first shipped.

## History

Nothing in this section feeds the page.

- v3 was first calibrated in September 2026 on ledger-8 mainnet and preview and
  on pre-release ledger-9 stagenet. That data and the September presets are in
  `data/archive/` (see `data/archive/README.md`), with the September capacity
  report (`CAPACITY_CEILING.html`).
- v3 then measured 0.26 vs 0.55 DUST for the same transfer in the guaranteed
  and fallible segments on pre-9.1 stagenet ("the fallible segment doubles the
  write cost"). Ledger 9.1.0.1 nets each segment's writes separately; on mainnet
  the two now cost the same.
- Concurrency was first verified on stagenet (2026-09-11) with Wallet SDK 1.x,
  before the local SDK 2 measurement above.
- Ledger 8 had a price floor of 5.4×10⁻¹⁸, which is why every mainnet
  transaction cost 1 SPECK before the ledger-9 upgrade.

### v1 vs v3 (September 2026)

| | v1 (May 2026, mbs-midnight/night-estimator) | v3 (this) |
|---|---|---|
| Fee model | two tiers, 0.30 / ~0.67 DUST, +0.004 per write | the ledger's own formula on measured five-dimension costs |
| Calibration | 5 explorer readings, preprod | 41,731 ledger-9 mainnet transactions costed with `Transaction.cost(params)` and compared with the fee each was charged |
| Price | fixed multipliers per "congestion level" (4×, 10×) | the actual controller: `1 + logit(fullness)/100` per block, floor of 10 |
| Block size | 200,000 B | 1,000,000 B (live parameter; the 200,000 was the genesis default) |
| Transfers | 0.30 DUST | 0.26 DUST |
| Contract calls | "±3% regardless of complexity" | 0.08 – 3.49 DUST across the mainnet call presets; state writes, not the proof, drive the spread |

