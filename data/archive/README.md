# data/archive

Historical inputs from NIGHT Estimator v3's first calibration (September 2026). **None of it feeds the page**:
the page reads only `src/presets.json` and `src/params.json`, which come from ledger-9 mainnet.

| File | What it is |
|---|---|
| `presets_v3_2026-09.json` | The September 2026 presets: shapes from ledger-8 mainnet and preview and pre-release ledger-9 stagenet, priced with stagenet's fee factors. Replaced by mainnet presets on 2026-12-05. |
| `shapes_mainnet_l8.jsonl` | 112 ledger-8 mainnet transactions (the last 6,000 blocks on 2026-09-03), costed with `@midnight-ntwrk/ledger-v8`. Every one was charged 1 SPECK (the ledger-8 price floor). |
| `shapes_preview_l8.jsonl` | 648 ledger-8 preview transactions, same window and method. Preview has since been relaunched as a new ledger-9 chain. |
| `shapes_stagenet_prel9.jsonl` | 562 stagenet transactions on pre-release ledger 9 (before 9.1.0.0/9.1.0.1), costed with the ledger-9 release candidate of the time. |
| `shapes_stagenet_prel9_ours.jsonl` | 12 of our own stagenet test transactions from the same period (shielded transfers, batch payouts, a DUST registration). |
| `CAPACITY_CEILING.html` | The September 2026 capacity report (transactions per block per shape on ledger-8 mainnet, preview and stagenet). Bannered as not current. |

Why it's kept: the v3 history in the README ("the fallible segment doubles the write cost", the v1 comparison)
was measured on this data.
