// summary.mjs -- the run summary for $GITHUB_STEP_SUMMARY (markdown on stdout).
import { readFileSync } from 'node:fs';

const st = JSON.parse(readFileSync('data/scan/refresh_status.json', 'utf8'));
const tested = process.env.TESTS_OUTCOME || 'skipped';
const committed = process.env.COMMIT_OUTCOME || 'skipped';
const L = [];
L.push(`## Refresh (${st.mode}): ${st.ok ? '✅ ok' : `❌ ${st.failureClass ?? 'unclassified'}`}`);
L.push('');
L.push('| | |', '|---|---|');
L.push(`| checked at | ${st.checkedAt} |`);
L.push(`| source | \`${st.source ?? '?'}\` |`);
if (st.tip) L.push(`| tip | block ${st.tip.height.toLocaleString('en-US')} (${st.tip.time}), protocolVersion ${st.tip.protocolVersion} |`);
if (st.live) L.push(`| last day | median price ${st.live.medianPrice}, max ${st.live.maxPrice}; ${st.live.dominant} dominant, ${st.live.settledState} |`);
L.push(`| material change | ${st.changed ? st.reasons.map((r) => r.replace(/\|/g, '/')).join('; ') : 'none'} |`);
if (st.scan) L.push(`| scan | blocks ${st.scan.from}–${st.scan.to}: ${st.scan.transactions} tx, ${st.scan.decodeErrors} decode errors, modeled vs exact max ${st.scan.modelVsExactMaxSpeck} SPECK, exact vs charged p99 ${(st.scan.exactVsChargedP99 * 100).toFixed(4)}% / max ${(st.scan.exactVsChargedMax * 100).toFixed(4)}% |`);
if (st.gate) L.push(`| gate | ${st.gate.pass ? 'pass' : st.gate.failures.join('; ')} |`);
if (st.churn) L.push(`| presets | ${st.churn.changed ? st.churn.reasons.join('; ') : 'within 2%: kept the committed presets'} |`);
L.push(`| tests + build | ${tested} |`);
L.push(`| commit | ${committed} |`);
if (st.reminder) L.push(`| reminder | ${st.reminder.message} |`);
if (!st.ok) L.push(`| detail | ${String(st.detail ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/\|/g, '/').slice(0, 300)} |`);
L.push('');
const r = st.requests ?? {};
L.push(`### Indexer requests: ${r.total ?? 0}`);
L.push(`daily part ${r.daily ?? 0}, scan ${r.scan ?? 0}, retries ${r.retries ?? 0}.`);
L.push('');
L.push(`Monthly estimate at this run's rates: ~${Math.round((st.mode === 'daily' ? r.daily : (r.daily ?? 5)) * (365 / 12) * (6 / 7) + (r.scan || 760) * (52 / 12) + (r.daily ?? 5) * (52 / 12))} requests (daily check 6 days a week, weekly check + scan).`);
console.log(L.join('\n'));
