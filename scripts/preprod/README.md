# Preprod presets: what's needed, and how to build them

> **Dated note (2026-12-05): Blockfrost preprod access ends 2026-12-30**
> (Blockfrost is shutting down: preview 15 Dec 2026, preprod 30 Dec 2026, mainnet
> 31 Jan 2027; no new accounts since 1 Dec 2026). If these presets aren't built by
> then, they need another preprod indexer that serves the indexer v4 schema. The
> scripts take any such endpoint through `INDEXER_URL` / `INDEXER_AUTH_HEADER` /
> `INDEXER_AUTH_VALUE`; see the main README, "Data source".

Three presets have no ledger-9 mainnet example and are shown as "not measured
yet" on the page:

| Preset | Why mainnet has none |
|---|---|
| `dust_registration` | Every mainnet registration is cNIGHT-backed: done on Cardano and replayed at the upgrade. Registering on Midnight needs native NIGHT, which won't exist on mainnet until governance enables the cNIGHT to NIGHT bridge. |
| `transfer_fallible` | No unshielded transfer in blocks 3,740,181-3,758,180 used the fallible segment. |
| `batch_payout_40` | The largest mainnet transfer in that range has 3 inputs and 2 outputs. |

The plan is to build each one on preprod (ledger 9, same versions as mainnet),
prove it, and cost the raw transaction with `Transaction.cost()` /
`Transaction.fees()` against `data/mainnet_params.json`. Label the result in
`presets.json` and the UI as **"built on preprod, priced at mainnet parameters"**
(`source.net = 'preprod'`; the UI already handles that label).

## What the next session needs

1. **A Blockfrost "Midnight Preprod" project ID.** Blockfrost rejects mainnet
   project IDs on preprod. Preprod endpoints:
   - indexer: `https://midnight-preprod.blockfrost.io/api/v0?project_id=<id>`
   - node RPC: `https://rpc.midnight-preprod.blockfrost.io?project_id=<id>`
2. **A dedicated preprod wallet**, used for nothing else, with its seed in
   `fee-estimator-3/.env.preprod` (git-ignored; add it to `.gitignore` first):
   ```
   BLOCKFROST_PREPROD_PROJECT_ID=nightpreprod...
   PREPROD_WALLET_SEED=<hex seed>
   ```
   The scripts must read the seed from the environment only and never print or
   log it.
3. **At least 5 tNIGHT UTXOs on that wallet:**
   - **4 registered for DUST**, with DUST accrued. These are the 4 inputs of the
     40-output payout, and they pay every fee. The preprod upgrade cleared
     registrations not backed by cNIGHT, so re-register after funding.
   - **1 unregistered**, for the registration transaction. It must be old
     enough that the DUST it would have generated since its creation covers the
     registration's own fee (`wallet.estimateRegistration`, then
     `wallet.waitForGeneratedDust`; see docs `guides/manage-dust`).
   - Fund from the preprod faucet (`https://midnight-tmnight-preprod.nethermind.dev/`,
     rate limited), then split into equal UTXOs, for example with `../night-splitter`.
4. **A local proof server 9.0.2.** One is already running on `localhost:16300`
   and `:26300` (`midnightntwrk/proof-server:9.0.2`). The one on `:6300` is
   9.0.0-rc.8; don't use it.

## Stack (isolated in this folder, own package.json)

Wallet SDK 2.0.1 (`@midnight-ntwrk/wallet-sdk`, facade 5.0.1) and
`@midnightntwrk/ledger-v9` 1.0.2, matching mainnet's support matrix. Don't share
`node_modules` with the estimator or with `../load-test` (which pins SDK 1.1.0
and can't transact on ledger 9). Verify versions with `npm view` before pinning.

## Commands (to be written; this is the plan)

```bash
cd scripts/preprod
npm install                                          # SDK 2.0.1 + ledger-v9 1.0.2, exact pins
node --env-file=../../.env.preprod preflight.mjs     # chain = "Midnight Preprod", wallet synced,
                                                     # 4 registered + 1 unregistered UTXO, DUST > 0
node --env-file=../../.env.preprod params.mjs        # preprod ledgerParameters -> ../../data/preprod_params.json,
                                                     # and a diff against mainnet of everything cost() reads:
                                                     # block_limits, the runtime cost model, baseline_cost,
                                                     # validation/guaranteed/fallible factors
node --env-file=../../.env.preprod build.mjs dust_registration   # registerNightUtxosForDustGeneration on the unregistered UTXO
node --env-file=../../.env.preprod build.mjs transfer_fallible   # 1 in, 2 out, unshielded offer in the FALLIBLE segment
                                                                 # (the SDK builds guaranteed by default: set the intent's
                                                                 # fallibleUnshieldedOffer via the ledger API)
node --env-file=../../.env.preprod build.mjs batch_payout_40     # 4 in, 40 out, guaranteed segment
#   each build: prove with the local 9.0.2 proof server, write the raw tx hex
#   to ../../data/preprod_raw/<id>.hex, submit, and wait for inclusion so the
#   preprod-charged fee is known too
node cost.mjs                                        # cost each raw tx with Transaction.cost/fees against
                                                     # ../../data/mainnet_params.json -> ../../data/preprod_shapes.jsonl
cd ../.. && npm run presets && npm test              # derive_presets picks up preprod_shapes.jsonl with source.net='preprod'
```

`derive_presets.mjs` needs a small addition to read `data/preprod_shapes.jsonl`;
the test already checks non-mainnet presets against `exactFeeSpeck`.

## Acceptance

- Each raw transaction deserializes with ledger-v9 1.0.2, was accepted on
  preprod, and `feeDust()` on its fractions equals `Transaction.fees(mainnetParams)`
  to within a few SPECK.
- Report any parameter that differs between preprod and mainnet and is read by
  `cost()`. If one does, cost with mainnet parameters anyway and say so.
- `transfer_fallible` vs `transfer_guaranteed` settles the "fallible doubles the
  write cost" question for transfers. It's already settled for calls: it no
  longer does.
