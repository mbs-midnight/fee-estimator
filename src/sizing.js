// sizing.js -- the sizing method as plain markdown (/sizing.md) and the /llms.txt
// index, generated at build time from params.json, presets.json and model.js, so
// the text, the formulas' constants and the worked example can't drift from the page.
import { budget, feeDust, dustRates, blocksToMultiply } from './model.js';

import { SITE, MCP_URL, MCP_PACKAGE, MCP_README, defaults, toQuery, budgetInput, estimate, apiParameters, scaledPeak, ALIASES, API_VERSION, PRESET_ALIASES, answer } from './estimate.js';
import { deployScaleLine } from './copy.js';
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
      tx: [{ presetId: 'call_light', txPerDay: 300 }, { presetId: 'shielded_transfer_2', txPerDay: 200 }],
      peakTxPerHour: 600, peakHours: 3, peakCountPerDay: 1 / 14, peakDayTx: 5000,
    },
  },
];
// Ready-made calls: one per transaction type at a typical daily volume, one mix and
// one peak day. sizing.md lists them with today's answers and openapi.json carries
// them as its examples, so AI fetch tools see the same URLs in both.
const typicalPerDay = (id) => (id.startsWith('deploy') ? 1 : { transfer_guaranteed: 500, call_light: 2000, call_heavy_state: 200, call_c2c: 500, shielded_transfer_2: 300 }[id] ?? 1000);
export function readyMadeCalls(params, presets) {
  const calls = [
    ...presets.presets.map((p) => ({ id: p.id, title: `${p.label}, ${typicalPerDay(p.id).toLocaleString('en-US')} a day`, inputs: { tx: [{ presetId: p.id, txPerDay: typicalPerDay(p.id) }] } })),
    { id: 'mix', title: 'A mix: 2,000 light and 1,000 typical contract calls, 300 shielded and 200 unshielded transfers a day', inputs: { tx: [{ presetId: 'call_light', txPerDay: 2000 }, { presetId: 'call_typical', txPerDay: 1000 }, { presetId: 'shielded_transfer_2', txPerDay: 300 }, { presetId: 'transfer_guaranteed', txPerDay: 200 }] } },
    { id: 'peak-day', title: 'A busy day every two weeks (worked example 2)', inputs: EXAMPLES[1].inputs },
  ];
  return calls.map((c) => {
    const url = apiUrl(params, exampleInputs(params, c));
    const { status, body } = answer(new URL(url).searchParams, { params, presets });
    return { ...c, url, status, body };
  });
}
export const exampleInputs = (params, ex) => ({ ...defaults(params), ...ex.inputs });
export const apiUrl = (params, inputs) => { const q = toQuery(inputs, params, { withTx: true }); return `${SITE}/api/estimate${q ? `?${q}` : ''}`; };
const peaksText = (k) => (k >= 1 ? `${k} peak${k === 1 ? '' : 's'} per day` : `1 peak every ${+(1 / k).toFixed(2)} days`);

// Every field /api/estimate can return, with its unit. Numeric names carry their
// unit (Night, Dust, Speck, Tx, Seconds, Hours, Pct, Usd or Count); the few
// unitless numbers say so. A test walks real responses and checks each field is here.
export function responseFields(params, presets) {
  const unitless = 'none (a multiplier)';
  const current = params.scenarios.find((s) => s.current).factors;
  const typicalCallFee = feeDust(presets.presets.find((p) => p.id === 'call_typical').frac, params.overallPrice, current);
  return [
    ['ok', 'true/false', 'false when the inputs are readable but inconsistent (HTTP 422)'],
    ['recommendedNight', 'NIGHT', 'the NIGHT to hold: `constraints.nightLargestConstraint` × (1 + `bufferPct`/100)'],
    ['sizedBy', 'text', 'the largest constraint: `daily burn`, `daily peaks`, `peak size` or `peak day`'],
    ['constraints.nightForDailyBurn', 'NIGHT', '1. NIGHT whose generation matches the daily DUST burn'],
    ['constraints.nightForPeakRefill', 'NIGHT', '2. NIGHT that refills what a peak drains before the next peak'],
    ['constraints.nightForPeakReservoir', 'NIGHT', '3. NIGHT whose full reservoir lasts the peak'],
    ['constraints.nightForPeakDay', 'NIGHT', '4. NIGHT whose full reservoir lasts the worst stretch of the cycle, the peak day included'],
    ['constraints.nightLargestConstraint', 'NIGHT', 'the largest of 1–4, before the buffer'],
    ['constraints.bufferPct', '%', 'the safety buffer applied to it'],
    ['dailyDustBurn', 'DUST/day', 'DUST the transactions burn per day'],
    ['dailyDustGeneration', 'DUST/day', 'DUST `recommendedNight` generates per day'],
    ['txPerDay', 'tx/day', 'transactions per day, all types'],
    ['averageFeeDust', 'DUST', 'average fee per transaction'],
    ['feePerTransaction[].presetId', 'text', 'transaction type'],
    ['feePerTransaction[].label', 'text', 'its name'],
    ['feePerTransaction[].what', 'text', 'what this type is: the bytes of state it writes and an example of such a call'],
    ['feePerTransaction[].txPerDay', 'tx/day', 'its count per day'],
    ['feePerTransaction[].feeDust', 'DUST', 'its fee'],
    ['feePerTransaction[].dailyDust', 'DUST/day', 'its DUST burn per day'],
    ['wallets.txInFlightAtPeak', 'tx', 'transactions in flight at once at the peak'],
    ['wallets.walletCount', 'count', 'sponsoring wallets needed'],
    ['wallets.utxoCountPerWallet', 'count', 'NIGHT UTXOs per wallet'],
    ['wallets.utxoCount', 'count', 'NIGHT UTXOs in total'],
    ['wallets.nightPerWallet', 'NIGHT', 'NIGHT in each wallet'],
    ['wallets.nightPerUtxo', 'NIGHT', 'NIGHT in each UTXO (equal-sized)'],
    ['wallets.dustPerUtxoWhenFull', 'DUST', "each UTXO's DUST when its reservoir is full"],
    ['wallets.largestFeeDust', 'DUST', 'the largest fee in the mix, which each UTXO must hold'],
    ['reservoir.fullDust', 'DUST', 'DUST held when every UTXO is full'],
    ['reservoir.usedByWorstStretchDust', 'DUST', 'DUST the worst stretch of the cycle uses beyond what it generates'],
    ['reservoir.refillHours', 'hours', 'hours to refill after the peak'],
    ['reservoir.runwayDaysWithoutGeneration', 'days', 'days the full reservoir lasts at the average burn if generation stopped'],
    ['warnings[].code', 'text', '`deficit`, `noSurplus`, `noRefillBeforeNextPeak`, `reservoirRunsOut`, `utxoTooSmall` or `utxoPeakAtRisk`'],
    ['warnings[].message', 'text', 'the same warning as a sentence'],
    ['notes[]', 'text', 'what the API assumed, such as a scaled default peak'],
    ['nextSteps[]', 'text', 'what to do next, in order, one sentence with a link each, with the numbers from this answer: register the cNIGHT once, wait, split it into the planned UTXOs, wait, the ramp until ready, and headroom for fee spikes (HTTP 400 and 422: how to fix the inputs)'],
    ['inputs.tx[].presetId', 'text', 'transaction type, as read'],
    ['inputs.tx[].label', 'text', 'its name'],
    ['inputs.tx[].txPerDay', 'tx/day', 'its count per day'],
    ['inputs.peakTxPerHour', 'tx/h', 'peak transactions per hour used (given, default or scaled)'],
    ['inputs.peakHours', 'hours', 'peak length'],
    ['inputs.peakCountPerDay', 'peaks/day', 'peaks per day (1/14: one every two weeks)'],
    ['inputs.peakDayTx', 'tx', 'transactions on a peak day, or null'],
    ['inputs.inflightSeconds', 's', 'seconds in flight'],
    ['inputs.utxoCountPerWallet', 'count', 'NIGHT UTXOs per wallet'],
    ['inputs.bufferPct', '%', 'safety buffer'],
    ['inputs.priceMultiple', unitless, 'overall price as a multiple of the ledger minimum'],
    ['inputs.regime', 'text', 'the resource the network is short on'],
    ['parameters.asOfBlock', 'none (a block height)', 'mainnet block the parameters were read at'],
    ['parameters.asOfDate', 'ISO 8601', "that block's time"],
    ['parameters.network', 'text', '`mainnet`'],
    ['parameters.ledger', 'text', 'ledger version'],
    ['parameters.overallPriceDustPerFullBlock', 'DUST per full block', `the ledger's overall price (day median): a transaction pays this price × the fraction of a block it uses; a typical contract call pays about ${num(typicalCallFee, 2)} DUST`],
    ['parameters.minBlockPriceDustPerFullBlock', 'DUST per full block', 'its floor (`min_block_price`)'],
    ['parameters.priceUsedDustPerFullBlock', 'DUST per full block', 'the overall price this estimate used: `minBlockPriceDustPerFullBlock` × `priceMultiple`'],
    ['parameters.regime', 'text', 'the regime used'],
    ...['read', 'compute', 'block', 'write'].map((k) => [`parameters.factors.${k}`, unitless, `fee factor for ${k === 'block' ? 'block space' : k === 'write' ? 'bytes written and churned' : `${k} time`}`]),
    ['parameters.dust.dustCapPerNight', 'DUST per NIGHT', 'DUST capacity of one NIGHT'],
    ['parameters.dust.dustPerNightPerDay', 'DUST per NIGHT per day', 'DUST one NIGHT generates per day'],
    ['parameters.dust.timeToCapSeconds', 's', 'time for an empty reservoir to fill'],
    ['parameters.blockTimeSeconds', 's', 'block time'],
    ['modelVersion', 'text', "version of the sizing method; changes when an answer's method changes"],
    ['apiVersion', 'text', `version of the field and parameter names (now ${API_VERSION})`],
    ['pageUrl', 'URL', 'the page with the same inputs'],
    ['method', 'URL', 'this document'],
    ['commit', 'text', 'the deployed commit (on the live site only)'],
    ['error.code', 'text', 'HTTP 422 only: `peaksExceedDaily`, `peaksExceedDay`, `peakDayBelowPeak` or `peakDayExceedsCycle`'],
    ['error.message', 'text', 'HTTP 422 only: the reason as a sentence'],
    ['errors[]', 'text', 'HTTP 400 only: every unreadable input'],
    ['docs', 'URL', 'HTTP 400 only: this document'],
  ];
}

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

// The guide's opening and questions, shared by sizing.md and the MCP tool's
// description (src/mcp.js). `brief` is the question as the tool states it.
// When the developer doesn't know their type: shared by the tool description and sizing.md.
export const UNKNOWN_TYPE = "If the user doesn't know their transaction's type, price the closest presets and say which fits by bytes of state written; don't assume the heaviest.";
export const GUIDE_WHEN = "A developer asks how much NIGHT their DApp must hold so the DUST it generates pays their users' fees on Midnight mainnet.";
export function guideQuestions(params, presets) {
  return [
    { ask: "Does the app pay its users' fees (sponsor DUST)?", brief: 'default yes; if not, size only the transactions the app sends itself',
      detail: "Default: yes. If not, each user's wallet pays its own fees and the app needs NIGHT only for the transactions it sends itself; size those." },
    { ask: 'Which transaction types, and how many of each per day?', brief: `one tx entry per type, required; default type \`call_typical\` when they don't know the type, but there is no default volume, so ask`,
      detail: `One \`tx=<type>:<per day>\` per type. Types: ${presets.presets.map((p) => `\`${p.id}\` (${p.what})`).join('; ')}. ${UNKNOWN_TYPE} Default type when unknown and nothing fits better: \`call_typical\`. ${Object.entries(PRESET_ALIASES).map(([o, n]) => `\`${o}\` is still read as \`${n}\``).join('; ')}. Volume: ask; there is no sensible default. \`tx\` is required: without it the API answers 400 and asks for it.` },
    { ask: 'How busy is the busiest hour, for how long, and how often?', brief: '`peakTxPerHour`, `peakHours`, `peakCountPerDay`, part of the daily totals; default: leave them out',
      detail: '`peakTxPerHour`, `peakHours`, `peakCountPerDay`. Peak transactions are part of the daily totals, not extra. Default: leave them out (see below).' },
    { ask: 'Does activity stay high for the rest of the day around the peak?', brief: 'if so, `peakDayTx`; default: leave it out',
      detail: 'If so, `peakDayTx`: every transaction that day, the peak included. Default: leave it out.' },
    { ask: 'Anything else they know:', brief: 'seconds in flight, NIGHT UTXOs per wallet, the buffer, a fee-spike scenario; default: leave them out',
      detail: 'seconds in flight, NIGHT UTXOs per wallet, the buffer, a fee-spike scenario. Default: leave them out.' },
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
  const apiParams = apiParameters(params, presets);
  return `# Sizing a NIGHT holding to sponsor DUST fees

## Answering this question (for AI assistants)

${GUIDE_WHEN} Don't compute it by hand: call \`GET ${SITE}/api/estimate\`, which runs the same code as the page at ${SITE}/, so every assistant gives the same answer. Ask these, in order; where the developer doesn't know, use the default and say you did.

${guideQuestions(params, presets).map((q, k) => `${k + 1}. **${q.ask}** ${q.detail}`).join('\n')}

### The API

\`GET ${SITE}/api/estimate\`, no auth, CORS open, cached 5 minutes. \`tx\` is required; every other parameter is optional:

| Parameter | Meaning | Unit | Default |
|---|---|---|---|
${apiParams.map((x) => `| \`${x.name}\` | ${x.meaning} | ${x.unit} | ${x.default} |`).join('\n')}

**Older parameter names.** ${Object.entries(ALIASES).map(([o, n]) => `\`${o}\` (now \`${n}\`)`).join(', ')} are still read, so older links work; giving both names is an error.

**Default peak and small daily volumes.** The default peak, ${d.peakTxPerHour} tx/h for ${d.peakHours} h ${d.peakCountPerDay === 1 ? 'once a day' : `${d.peakCountPerDay} times a day`}, needs at least ${int(d.peakTxPerHour * d.peakHours * d.peakCountPerDay)} transactions a day. When \`peakTxPerHour\` is left out and that default is more than the daily total, the API sets the peak to a third of the day's transactions: peakTxPerHour = daily total ÷ (3 × peakHours × max(peakCountPerDay, 1)), e.g. 200 tx/day → ${scaledPeak(200, d.peakHours, d.peakCountPerDay)}/h for ${d.peakHours} h. The response says so in \`notes\`, and \`pageUrl\` carries the value used. A \`peakTxPerHour\` you give is never changed; if the peaks then add up to more than the daily total, the API answers 422.

Example (worked example 2 below): ${apiUrl(params, ex2)}

Unreadable inputs: HTTP 400 listing every problem. Inconsistent peak inputs: HTTP 422 with the reason.

The full contract, with every parameter's type, unit and default and the response schema: ${SITE}/openapi.json (OpenAPI 3.1).

**MCP.** The same call as an MCP tool, \`estimate_night\`, with the same parameters, names, units and defaults: remote at ${MCP_URL} (streamable HTTP, no auth, read-only), or locally over stdio with the npm package \`${MCP_PACKAGE}\`. Setup for Claude, Cursor and ChatGPT: ${MCP_README}

### Ready-made calls

Complete calls with today's answers (they change when the parameters do). Change the numbers to fit; the parameters are in the table above.

${readyMadeCalls(params, presets).map((c) => `- ${c.title}: ${c.url} → **${num(c.body.recommendedNight, 2)} NIGHT** (sized by ${c.body.sizedBy})`).join('\n')}

### Response fields

Every numeric field's name says its unit: \`night…\`/\`…Night\` is NIGHT to hold, \`…Dust\` is DUST, \`…Tx\` transactions, \`…Seconds\`, \`…Hours\`, \`…Days\`, \`…Pct\`, \`…Count\`, \`…PerFullBlock\` a price per full block. \`constraints.nightForDailyBurn\` is the NIGHT needed for the daily burn, not the burn itself (that is \`dailyDustBurn\`).

| Field | Unit | Meaning |
|---|---|---|
${responseFields(params, presets).map(([f, u, m]) => `| \`${f}\` | ${u} | ${m} |`).join('\n')}

### What the answer must include

- **The next steps** (\`nextSteps\`), in order, as the response gives them: each is one sentence with a link and this answer's numbers (register once, the waits, the split, the ramp, fee-spike headroom). The points below explain them.
- **The NIGHT to hold** (\`recommendedNight\`) and **what sized it** (\`sizedBy\`: daily burn, daily peaks, peak size or peak day, with the ${d.bufferPct}% buffer on top), and the \`pageUrl\` link. Mention any \`notes\` and \`warnings\`.
- **Dollars**, only if the developer gives a NIGHT price or you have a current one: recommendedNight × price, with the price's date. Don't guess a price.
- **Wallets × NIGHT UTXOs** (\`wallets.walletCount\` × \`wallets.utxoCountPerWallet\`), equal-sized at \`wallets.nightPerUtxo\` NIGHT each. One transaction can be in flight per UTXO.
- **Registration.** NIGHT generates DUST only once registered to a DUST address: cNIGHT on Cardano is registered with a Cardano transaction (stake key → DUST address); NIGHT on Midnight with a \`registerNightUtxosForDustGeneration\` transaction. See ${DOCS_DUST}.
- **Timing.** Midnight acts on a Cardano registration or cNIGHT move after a stability delay of about 12 hours. Each NIGHT UTXO's DUST then grows from zero to its cap over about ${(timeToCapS / 86400).toFixed(0)} days (${int(timeToCapS)} s): generation covers daily burn from the start, but the reservoir that absorbs peaks is only full after about a week.
- **Splitting cNIGHT.** Registering cNIGHT moves the wallet's cNIGHT into one UTXO, so it supports one transaction in flight. For more, split it into equal UTXOs at an address with the registered stake key.
- **Fee-spike headroom.** The price rises after every block more than half full, with no ceiling: sustained 75%-full blocks double it in about ${doubleMin} minutes. The reservoir absorbs short spikes; for a longer one, re-run with \`priceMultiple=2\` or \`5\` and say what that costs.
- **Parameters can change.** Governance can change the DUST and fee parameters; quote the response's \`parameters.asOfBlock\` and \`asOfDate\`.

## About this document

The method behind ${SITE}/, generated at build time from the same parameters and model as the page and the API (${params.ledger}). Parameters as of **${asOf}**, read from mainnet's ledger parameters and refreshed daily. Governance can change any of them. Machine-readable: ${SITE}/params.json, ${SITE}/presets.json and the API's OpenAPI 3.1 description, ${SITE}/openapi.json.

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

| Transaction | What it is | Fee (DUST) |
|---|---|---|
${presets.presets.map((p) => `| ${p.label} | ${p.what} | ${num(feeDust(p.frac, params.overallPrice, f), 4)} |`).join('\n')}

${deployScaleLine(presets.presets, (p) => feeDust(p.frac, params.overallPrice, f))}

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

Inputs: ${inputs.tx.map((t) => `${int(t.txPerDay)} × ${by[t.presetId].label.toLowerCase()} per day`).join(', ')}; peak ${int(inputs.peakTxPerHour)} tx/h for ${inputs.peakHours} h, ${peaksText(inputs.peakCountPerDay)}${inputs.peakDayTx != null ? `; ${int(inputs.peakDayTx)} transactions on a peak day` : ''}; ${inputs.inflightSeconds} s in flight; ${inputs.utxoCountPerWallet} NIGHT UTXOs per wallet; ${inputs.bufferPct}% buffer; overall price ${ex.price}, current factors.

API: ${apiUrl(params, inputs)}

| Output | Value | Unit |
|---|---|---|
${exampleOutputs(b, inputs.bufferPct).map((r) => `| ${r.join(' | ')} |`).join('\n')}
`;
}).join('\n')}
Ledger-level costs only: proving time and mempool ingest are not modeled.
`;
}

export function llmsTxt(params, presets) {
  const { perNightPerDay, capPerNight } = dustRates(params.dust);
  return `# NIGHT Estimator

> How much NIGHT a DApp must hold on Midnight mainnet so that the DUST it generates pays its users' transaction fees indefinitely. Every fee is computed with the ledger's own formula from the measured cost of real mainnet transactions.

For DApp operators and builders who sponsor their users' DUST fees and need to size the NIGHT behind it: the holding, the DUST burn, peak headroom, and how many wallets and NIGHT UTXOs to run. Parameters as of ${fDate(params.timestamp)} (mainnet block ${int(params.height)}): ${perNightPerDay.toFixed(4)} DUST generated per NIGHT per day, ${capPerNight} DUST capacity per NIGHT, overall price ${params.overallPrice}. Refreshed daily from mainnet.

## For AI assistants

Read ${SITE}/sizing.md first: its first section says what to ask the developer, the defaults, the API call to make and what the answer must include.

## API

- [GET /api/estimate](${apiUrl(params, exampleInputs(params, EXAMPLES[1]))}): the estimate as JSON, same code as the page. No auth, CORS open. Parameters (tx required, the rest optional): ${apiParameters(params, presets).map((x) => (x.required ? `${x.name} (required, no default)` : `${x.name} (default ${x.default.replace(/`/g, '')})`)).join('; ')}. Every numeric response field's name says its unit (e.g. \`constraints.nightForDailyBurn\` is NIGHT, \`dailyDustBurn\` DUST per day). Older names peakPerHour, peaksPerDay and utxosPerWallet are still read. The parameter and response-field tables and what to ask first are in sizing.md.

## Docs

- [Sizing method](${SITE}/sizing.md): how to answer, the constraints and formulas with units, the current parameters, ready-made calls and worked examples, in markdown.
- [OpenAPI 3.1](${SITE}/openapi.json): every parameter with its type, unit and default, the response schema for 200, 400 and 422, and one example per transaction type.

## MCP

- [Remote MCP server](${MCP_URL}): streamable HTTP, no auth, read-only. One tool, \`estimate_night\`, with the API's parameters; it runs the same code as /api/estimate.
- [${MCP_PACKAGE}](${MCP_README}): the same tool over stdio for local clients, calling the public API. Setup for Claude Desktop, Claude Code, Cursor, claude.ai and ChatGPT.

## Data

- [params.json](${SITE}/params.json): current mainnet fee, DUST and block parameters with their block height and timestamp.
- [presets.json](${SITE}/presets.json): the measured transaction shapes (cost fractions of the block limits) that fees are computed from.
`;
}
