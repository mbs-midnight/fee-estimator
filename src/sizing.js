// sizing.js -- the sizing method as plain markdown (/sizing.md) and the /llms.txt
// index, generated at build time from params.json, presets.json and model.js, so
// the text, the formulas' constants and the worked example can't drift from the page.
import { budget, feeDust, dustRates } from './model.js';

export const SITE = 'https://night-fee-estimator.vercel.app';

// The worked example: the page's default inputs.
export const EXAMPLE = {
  rows: [{ presetId: 'call_typical', txPerDay: 1000 }, { presetId: 'transfer_guaranteed', txPerDay: 200 }],
  bufferPct: 25, peakTxPerHour: 300, peakHours: 2, peaksPerDay: 1, utxosPerWallet: 10,
};

const fDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const num = (n, d = 2) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '∞');
const int = (n) => n.toLocaleString('en-US');

export function exampleInputs(params, presets) {
  const by = Object.fromEntries(presets.presets.map((p) => [p.id, p]));
  const current = params.scenarios.find((s) => s.current);
  return {
    rows: EXAMPLE.rows.map((r) => ({ ...r, frac: by[r.presetId].frac, label: by[r.presetId].label })),
    price: params.overallPrice, factors: current.factors, dust: params.dust,
    bufferPct: EXAMPLE.bufferPct, nightUsd: 0, peakTxPerHour: EXAMPLE.peakTxPerHour, peakHours: EXAMPLE.peakHours,
    peaksPerDay: EXAMPLE.peaksPerDay, inflightSeconds: params.inflightProxy?.p90S ?? 30, utxosPerWallet: EXAMPLE.utxosPerWallet,
  };
}

// The example's outputs, in the order and format sizing.md prints them. The test
// recomputes budget() and checks every row.
export function exampleOutputs(b) {
  return [
    ['Transactions per day', num(b.txPerDay, 0), 'tx/day'],
    ['Average fee', num(b.avgFee, 4), 'DUST'],
    ['Daily burn', num(b.dailyBurn, 2), 'DUST/day'],
    ['Equilibrium (daily burn)', num(b.nightEquilibrium, 2), 'NIGHT'],
    ['Daily burn + buffer', num(b.nightForBurn, 2), 'NIGHT'],
    ['Peak refill', num(b.nightForRefill, 2), 'NIGHT'],
    ['Reservoir lasts the peak', num(b.nightForReservoir, 2), 'NIGHT'],
    ['**Recommended holding**', `**${num(b.nightRecommended, 2)}**`, `NIGHT (sized by: ${b.sizedBy})`],
    ['Full reservoir', num(b.reservoirDust, 2), 'DUST'],
    ['Transactions in flight at peak', num(b.concurrent, 0), 'tx'],
    ['Wallets', num(b.walletsNeeded, 0), `(${b.utxos} NIGHT UTXOs each)`],
    ['NIGHT per UTXO', num(b.nightPerUtxo, 2), 'NIGHT'],
    ['DUST per UTXO when full', num(b.utxoReservoirDust, 2), `DUST (largest fee in the mix: ${num(b.maxFee, 4)} DUST)`],
  ];
}

export function sizingMarkdown(params, presets) {
  const { capPerNight, perNightPerDay, timeToCapS } = dustRates(params.dust);
  const current = params.scenarios.find((s) => s.current);
  const ex = exampleInputs(params, presets);
  const b = budget(ex);
  const f = current.factors, L = params.blockLimits;
  const asOf = `${fDate(params.timestamp)} (mainnet block ${int(params.height)})`;
  return `# Sizing a NIGHT holding to sponsor DUST fees

How much NIGHT must a DApp hold so that the DUST it generates pays its users' transaction fees indefinitely, on Midnight mainnet (${params.ledger})? This is the method behind ${SITE}/, generated from the same parameters and model as the page.

Parameters as of **${asOf}**, read from mainnet's ledger parameters and refreshed daily. Governance can change any of them. Machine-readable: ${SITE}/params.json and ${SITE}/presets.json.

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

Inputs: transactions per day by type (the mix), a peak of P transactions per hour lasting h hours, k peaks per day (the peak transactions are part of the daily total), seconds each transaction is in flight, NIGHT UTXOs per wallet, and a safety buffer β. Write G = ${perNightPerDay.toFixed(7)} DUST per NIGHT per day, g = G / 24 per hour, C = ${capPerNight} DUST per NIGHT.

1. **Daily burn.** Burn B = Σ (tx/day × fee) [DUST/day]. Generation must match it: N_eq = B / G [NIGHT]. With the buffer: N_burn = N_eq × (1 + β).
2. **Peak refill.** A peak burns at P × avg_fee [DUST/h]; the other hours carry the rest of the day at the off-peak rate b_off = (B − P·avg_fee·h·k) / (24 − h·k). What a peak drains must come back before the next one, gap = 24/k − h hours later: N_refill = (P·avg_fee·h + gap·b_off) / (g·(gap + h)) [NIGHT]. With evenly spaced peaks this equals N_eq.
3. **Reservoir.** A full reservoir (N × C DUST) must last the peak while generating: N_res = P·avg_fee·h / (C + g·h) [NIGHT].
4. **Concurrency.** Each registered NIGHT UTXO backs one DUST UTXO, and a wallet can have one transaction in flight per DUST UTXO. In flight at peak: n = ⌈P / 3600 × seconds in flight⌉. Wallets = ⌈n / UTXOs per wallet⌉. Each UTXO's full reservoir, N / (wallets × UTXOs) × C DUST, must hold at least the largest fee in the mix.

**Recommended holding** = max(N_burn, N_refill, N_res). The page names the one that binds ("sized by").

## Worked example

Inputs: ${ex.rows.map((r) => `${int(r.txPerDay)} × ${r.label.toLowerCase()} per day`).join(', ')}; peak ${int(ex.peakTxPerHour)} tx/h for ${ex.peakHours} h, ${ex.peaksPerDay} peak per day; ${ex.inflightSeconds} s in flight; ${ex.utxosPerWallet} NIGHT UTXOs per wallet; ${ex.bufferPct}% buffer; overall price ${ex.price}, current factors.

| Output | Value | Unit |
|---|---|---|
${exampleOutputs(b).map((r) => `| ${r.join(' | ')} |`).join('\n')}

Ledger-level costs only: proving time and mempool ingest are not modeled.
`;
}

export function llmsTxt(params) {
  const { perNightPerDay, capPerNight } = dustRates(params.dust);
  return `# NIGHT Estimator

> How much NIGHT a DApp must hold on Midnight mainnet so that the DUST it generates pays its users' transaction fees indefinitely. Every fee is computed with the ledger's own formula from the measured cost of real mainnet transactions.

For DApp operators and builders who sponsor their users' DUST fees and need to size the NIGHT behind it: the holding, the DUST burn, peak headroom, and how many wallets and NIGHT UTXOs to run. Parameters as of ${fDate(params.timestamp)} (mainnet block ${int(params.height)}): ${perNightPerDay.toFixed(4)} DUST generated per NIGHT per day, ${capPerNight} DUST capacity per NIGHT, overall price ${params.overallPrice}. Refreshed daily from mainnet.

## Docs

- [Sizing method](${SITE}/sizing.md): the constraints and formulas with units, the current parameters and a worked example, in markdown.

## Data

- [params.json](${SITE}/params.json): current mainnet fee, DUST and block parameters with their block height and timestamp.
- [presets.json](${SITE}/presets.json): the measured transaction shapes (cost fractions of the block limits) that fees are computed from.
`;
}
