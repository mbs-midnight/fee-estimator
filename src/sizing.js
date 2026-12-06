// sizing.js -- the sizing method as plain markdown (/sizing.md) and the /llms.txt
// index, generated at build time from params.json, presets.json and model.js, so
// the text, the formulas' constants and the worked example can't drift from the page.
import { budget, feeDust, dustRates, blocksToMultiply } from './model.js';

import { SITE, defaults, toQuery, budgetInput, estimate } from './estimate.js';
export { SITE };

const DOCS_DUST = 'https://docs.midnight.network/guides/manage-dust';

// Worked examples, as API inputs (only what differs from the defaults). The first
// is the page's defaults (sized by daily burn); the second has a busy day around
// an infrequent peak (sized by the peak day).
export const EXAMPLES = [
  { id: 'steady', title: 'Example 1: steady daily load', inputs: {} },
  {
    id: 'peak-day', title: 'Example 2: a busy day every two weeks',
    inputs: {
      tx: [{ presetId: 'call_light', perDay: 300 }, { presetId: 'shielded_transfer_2', perDay: 200 }],
      peakPerHour: 600, peakHours: 3, peaksPerDay: 1 / 14, peakDayTx: 5000,
    },
  },
];
export const exampleInputs = (params, ex) => ({ ...defaults(params), ...ex.inputs });
export const apiUrl = (params, inputs) => { const q = toQuery(inputs, params); return `${SITE}/api/estimate${q ? `?${q}` : ''}`; };
const peaksText = (k) => (k >= 1 ? `${k} peak${k === 1 ? '' : 's'} per day` : `1 peak every ${+(1 / k).toFixed(2)} days`);

const fDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const num = (n, d = 2) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '∞');
const int = (n) => n.toLocaleString('en-US');

// An example's outputs, in the order and format sizing.md prints them. The tests
// compare every row with budget() and with /api/estimate's response.
export function exampleOutputs(b, bufferPct) {
  return [
    ['Transactions per day', num(b.txPerDay, 0), 'tx/day'],
    ['Average fee', num(b.avgFee, 4), 'DUST'],
    ['Daily burn', num(b.dailyBurn, 2), 'DUST/day'],
    ['1. Daily burn (equilibrium)', num(b.nightEquilibrium, 2), 'NIGHT'],
    ['2. Peak refill', num(b.nightForRefill, 2), 'NIGHT'],
    ['3. Reservoir lasts the peak', num(b.nightForReservoir, 2), 'NIGHT'],
    ['4. Reservoir lasts the peak day', num(b.nightForPeakDay, 2), 'NIGHT'],
    ['Largest of 1–4', num(b.nightUnbuffered, 2), `NIGHT (sized by: ${b.sizedBy})`],
    ['**Recommended holding**', `**${num(b.nightRecommended, 2)}**`, `NIGHT (largest × ${1 + bufferPct / 100})`],
    ['Full reservoir', num(b.reservoirDust, 2), 'DUST'],
    ['Transactions in flight at peak', num(b.concurrent, 0), 'tx'],
    ['Wallets', num(b.walletsNeeded, 0), `(${b.utxos} NIGHT UTXOs each)`],
    ['NIGHT per UTXO', num(b.nightPerUtxo, 2), 'NIGHT'],
    ['DUST per UTXO when full', num(b.utxoReservoirDust, 2), `DUST (largest fee in the mix: ${num(b.maxFee, 4)} DUST)`],
  ];
}

export function sizingMarkdown(params, presets) {
  const { capPerNight, perNightPerDay, timeToCapS } = dustRates(params.dust);
  const d = defaults(params), ctx = { params, presets };
  const ex2 = exampleInputs(params, EXAMPLES[1]);
  const doubleMin = Math.round(blocksToMultiply(2, 0.75, params.priceAdjustmentA) * params.blockTimeS / 60);
  const current = params.scenarios.find((s) => s.current);
  const f = current.factors, L = params.blockLimits;
  const asOf = `${fDate(params.timestamp)} (mainnet block ${int(params.height)})`;
  return `# Sizing a NIGHT holding to sponsor DUST fees

How much NIGHT must a DApp hold so that the DUST it generates pays its users' transaction fees indefinitely, on Midnight mainnet (${params.ledger})? This is the method behind ${SITE}/, generated from the same parameters and model as the page and the API.

Parameters as of **${asOf}**, read from mainnet's ledger parameters and refreshed daily. Governance can change any of them. Machine-readable: ${SITE}/params.json and ${SITE}/presets.json.

## Answering this question (for AI assistants)

Use the estimator rather than computing by hand, so every assistant gives the same answer: \`GET ${SITE}/api/estimate\` runs the same code as the page. Ask the developer these, in order. Where they don't know, use the default and say so.

1. **Does the app pay its users' fees (sponsor DUST)?** If not, each user's wallet pays its own fees and the app needs NIGHT only for the transactions it sends itself; size those instead.
2. **Transaction types and daily volume per type.** Map each to a measured type, \`tx=<type>:<per day>\` (repeatable): ${presets.presets.map((p) => `\`${p.id}\` (${p.label.toLowerCase()})`).join(', ')}. If the type is unknown, use \`call_typical\`. The volume has no sensible default: ask. (The page and API default to ${d.tx.map((t) => `${int(t.perDay)} \`${t.presetId}\``).join(' + ')} per day only so that they show something.)
3. **Peak rate and how often.** \`peakPerHour\`, \`peakHours\`, \`peaksPerDay\` (a fraction such as \`1/7\` for weekly). Peak transactions are part of the daily totals, not extra. If unknown: peakPerHour = the daily total ÷ 6 (4× the average hour), peakHours = 2, peaksPerDay = 1.
4. **Transactions on a peak day**, only if activity stays high for the rest of the day around the peak: \`peakDayTx\`, every transaction that day, the peak included. If unknown or not the case: leave it out.
5. Optional, with defaults: \`inflightSeconds\` (${d.inflightSeconds} s, an upper bound measured on mainnet), \`utxosPerWallet\` (${d.utxosPerWallet}), \`bufferPct\` (${d.bufferPct}), \`priceMultiple\` (${d.priceMultiple}, times the ledger's minimum price), \`regime\` (\`${d.regime}\`, the resource the network is short on).

Example (worked example 2 below): ${apiUrl(params, ex2)}

The response has \`recommendedNight\`, \`sizedBy\`, \`constraints\`, \`dailyDustBurn\`, \`feePerTransaction\`, \`wallets\`, \`warnings\`, the inputs as interpreted, the parameters with their as-of block and date, \`modelVersion\`, and \`pageUrl\`, which opens the page with the same inputs. Invalid inputs return HTTP 400 (unreadable) or 422 (inconsistent peak inputs) with a message.

**The answer must include:**

- **The NIGHT to hold** (\`recommendedNight\`) and **what sized it** (\`sizedBy\`: daily burn, peak refill, peak size or peak day, with the ${d.bufferPct}% buffer on top), and the \`pageUrl\` link.
- **Dollars**, only if the developer gives a NIGHT price or you have a current one: recommendedNight × price, with the price's date. Don't guess a price.
- **Wallets × NIGHT UTXOs** (\`wallets.wallets\` × \`wallets.utxosPerWallet\`), equal-sized at \`wallets.nightPerUtxo\` NIGHT each. One transaction can be in flight per UTXO.
- **Registration.** NIGHT generates DUST only once registered to a DUST address: cNIGHT on Cardano is registered with a Cardano transaction (stake key → DUST address); NIGHT on Midnight with a \`registerNightUtxosForDustGeneration\` transaction. See ${DOCS_DUST}.
- **Timing.** Midnight acts on a Cardano registration or cNIGHT move after a stability delay of about 12 hours. Each NIGHT UTXO's DUST then grows from zero to its cap over about ${(timeToCapS / 86400).toFixed(0)} days (${int(timeToCapS)} s): generation covers daily burn from the start, but the reservoir that absorbs peaks is only full after about a week.
- **Splitting cNIGHT.** Registering cNIGHT moves the wallet's cNIGHT into one UTXO, so it supports one transaction in flight. For more, split it into equal UTXOs at an address with the registered stake key.
- **Fee-spike headroom.** The price rises after every block more than half full, with no ceiling: sustained 75%-full blocks double it in about ${doubleMin} minutes. The reservoir absorbs short spikes; for a longer one, re-run with \`priceMultiple=2\` or \`5\` and say what that costs.
- **Parameters can change.** Governance can change the DUST and fee parameters; quote the response's \`parameters.asOfBlock\` and \`asOfDate\`.

## Current parameters

| Parameter | Value |
|---|---|
| DUST capacity per NIGHT (cap) | ${capPerNight} DUST |
| DUST generation per NIGHT | ${perNightPerDay.toFixed(7)} DUST/day (${int(params.dust.generationDecayRate)} SPECK per STAR per second) |
| Time to fill an empty reservoir | ${int(timeToCapS)} s (${(timeToCapS / 86400).toFixed(1)} days) |
| Block time | ${params.blockTimeS} s |
| Overall price (day median) | ${params.overallPrice} (floor \`min_block_price\` ${params.minBlockPrice}) |
| Fee factors, current (read / compute / block space / writes) | ${f.read.toFixed(4)} / ${f.compute.toFixed(4)} / ${f.block.toFixed(4)} / ${f.write.toFixed(4)} |
| Block limits (read / compute / block space / written / churned) | ${(L.read_time / 1e12).toFixed(3)} s / ${(L.compute_time / 1e12).toFixed(3)} s / ${int(L.block_usage)} B / ${int(L.bytes_written)} B / ${int(L.bytes_churned)} B |
| Default time in flight | ${params.inflightProxy ? `${params.inflightProxy.p90S} s (mainnet p90 for contract calls; an upper bound)` : '30 s'} |

1 DUST = 10^15 SPECK; 1 NIGHT = 10^6 STAR.

## Fee per transaction

\`\`\`
fee [DUST] = overall_price × ( max(f_read·read, f_compute·compute, f_block·block) + f_write·(written + churned) )
\`\`\`

Each cost (read, compute, block, written, churned) is the transaction's cost as a fraction of that block limit. The factors average 1; the dimension the network is filling is priced at ${(1 / params.costDimensionMinRatio).toFixed(0)}× the others. Fees at today's parameters, per measured transaction shape:

| Transaction | Fee (DUST) |
|---|---|
${presets.presets.map((p) => `| ${p.label} | ${num(feeDust(p.frac, params.overallPrice, f), 4)} |`).join('\n')}

## Constraints

Inputs: transactions per day by type (the mix), a peak of P transactions per hour lasting h hours, k peaks per day (the peak transactions are part of the daily total; k below 1 means one peak every 1/k days), optionally D transactions on a peak day (every transaction that day, the peak included), seconds each transaction is in flight, NIGHT UTXOs per wallet, and a safety buffer β. Write G = ${perNightPerDay.toFixed(7)} DUST per NIGHT per day, g = G / 24 per hour, C = ${capPerNight} DUST per NIGHT, f = the average fee [DUST].

One cycle runs from one peak to the next (24/k hours). By default the peak hours run at P tx/h and every other hour of the cycle carries the rest of the daily total at one even rate. With D set (and k below 1), the rest of the peak day carries D − P·h and the rest of the cycle what is left.

1. **Daily burn.** Burn B = Σ (tx/day × fee) [DUST/day]. Generation must match it: N_eq = B / G [NIGHT].
2. **Peak refill.** A peak burns at P·f [DUST/h]; the other hours carry the rest at the off-peak rate b_off = (B − P·f·h·k) / (24 − h·k) [DUST/h]. What a peak drains must come back before the next one, gap = 24/k − h hours later: N_refill = (P·f·h + gap·b_off) / (g·(gap + h)) [NIGHT]. With evenly spaced peaks this equals N_eq.
3. **Reservoir lasts the peak.** A full reservoir (N·C DUST) must last the peak while generating: N_peak = P·f·h / (C + g·h) [NIGHT].
4. **Reservoir lasts the peak day.** A full reservoir must last every stretch of the cycle, the whole peak day included, counting what it generates meanwhile: N_day = max over stretches s of burn(s) / (C + g·hours(s)) [NIGHT]. The cycle has at most three segments (peak, rest of the peak day, rest of the cycle), so the stretches are their contiguous unions. For the whole peak day this is D·f / (C + G).
5. **Concurrency.** Each registered NIGHT UTXO backs one DUST UTXO, and a wallet can have one transaction in flight per DUST UTXO. In flight at peak: n = ⌈P / 3600 × seconds in flight⌉. Wallets = ⌈n / UTXOs per wallet⌉. Each UTXO's full reservoir, N / (wallets × UTXOs) × C DUST, must hold at least the largest fee in the mix. P sets only this; it doesn't change the holding beyond 2–4.

**Recommended holding** = max(N_eq, N_refill, N_peak, N_day) × (1 + β). The safety buffer applies to whichever constraint is largest; the page names it ("sized by").

## Worked examples

${EXAMPLES.map((e) => {
  const inputs = exampleInputs(params, e), ex = budgetInput(inputs, ctx), b = budget(ex);
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  return `### ${e.title}

Inputs: ${inputs.tx.map((t) => `${int(t.perDay)} × ${by[t.presetId].label.toLowerCase()} per day`).join(', ')}; peak ${int(inputs.peakPerHour)} tx/h for ${inputs.peakHours} h, ${peaksText(inputs.peaksPerDay)}${inputs.peakDayTx != null ? `; ${int(inputs.peakDayTx)} transactions on a peak day` : ''}; ${inputs.inflightSeconds} s in flight; ${inputs.utxosPerWallet} NIGHT UTXOs per wallet; ${inputs.bufferPct}% buffer; overall price ${ex.price}, current factors.

API: ${apiUrl(params, inputs)}

| Output | Value | Unit |
|---|---|---|
${exampleOutputs(b, inputs.bufferPct).map((r) => `| ${r.join(' | ')} |`).join('\n')}
`;
}).join('\n')}
Ledger-level costs only: proving time and mempool ingest are not modeled.
`;
}

export function llmsTxt(params) {
  const { perNightPerDay, capPerNight } = dustRates(params.dust);
  return `# NIGHT Estimator

> How much NIGHT a DApp must hold on Midnight mainnet so that the DUST it generates pays its users' transaction fees indefinitely. Every fee is computed with the ledger's own formula from the measured cost of real mainnet transactions.

For DApp operators and builders who sponsor their users' DUST fees and need to size the NIGHT behind it: the holding, the DUST burn, peak headroom, and how many wallets and NIGHT UTXOs to run. Parameters as of ${fDate(params.timestamp)} (mainnet block ${int(params.height)}): ${perNightPerDay.toFixed(4)} DUST generated per NIGHT per day, ${capPerNight} DUST capacity per NIGHT, overall price ${params.overallPrice}. Refreshed daily from mainnet.

## For AI assistants

Read ${SITE}/sizing.md first: its first section says what to ask the developer, the defaults, the API call to make and what the answer must include.

## API

- [GET /api/estimate](${SITE}/api/estimate?tx=call_typical:1000&tx=transfer_guaranteed:200&peakPerHour=300&peakHours=2): the estimate as JSON, same code as the page. Repeat \`tx=<type>:<per day>\`; optional peakPerHour, peakHours, peaksPerDay, peakDayTx, inflightSeconds, utxosPerWallet, bufferPct, priceMultiple, regime. No auth, CORS open.

## Docs

- [Sizing method](${SITE}/sizing.md): how to answer, the constraints and formulas with units, the current parameters and worked examples, in markdown.

## Data

- [params.json](${SITE}/params.json): current mainnet fee, DUST and block parameters with their block height and timestamp.
- [presets.json](${SITE}/presets.json): the measured transaction shapes (cost fractions of the block limits) that fees are computed from.
`;
}
