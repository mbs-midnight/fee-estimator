// issues.mjs -- open or update one GitHub issue per failure class, plus the
// data-source shutdown reminder; close source/schema/gate issues when a run
// succeeds again. Uses the gh CLI with GH_TOKEN (the workflow's GITHUB_TOKEN).
//
// Usage: node scripts/refresh/issues.mjs
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { swingIssue } from './lib.mjs';

const st = JSON.parse(readFileSync('data/scan/refresh_status.json', 'utf8'));
const run = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '(local run)';
const LABEL = 'refresh';
// Who new issues are assigned to (REFRESH_ASSIGNEE overrides).
const ASSIGNEE = process.env.REFRESH_ASSIGNEE || 'mbs-midnight';
const TITLES = {
  source_unavailable: 'Refresh: data source unavailable',
  schema_mismatch: 'Refresh: data source schema mismatch',
  upgrade_detected: 'Refresh: network upgrade detected',
  gate_failed: 'Refresh: validation gate failed',
  error: 'Refresh: unclassified failure',
  reminder: 'Data source shuts down 2027-01-31: switch INDEXER_URL',
};
const AUTO_CLOSE = ['source_unavailable', 'schema_mismatch', 'gate_failed', 'error'];
const clean = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/(project_id|token|key|auth)[=:]\s*\S+/gi, '$1=<redacted>');

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] });
const openIssue = (title) => JSON.parse(gh(['issue', 'list', '--state', 'open', '--label', LABEL, '--search', `"${title}" in:title`, '--json', 'number,title']))
  .find((i) => i.title === title);

function upsert(title, body) {
  const existing = openIssue(title);
  if (existing) { gh(['issue', 'comment', String(existing.number), '--body-file', '-'], body); console.log(`commented on #${existing.number}: ${title}`); }
  else {
    const url = gh(['issue', 'create', '--title', title, '--label', LABEL, '--body-file', '-'], body).trim();
    console.log(`opened ${url}`);
    // Assigned so someone is notified of it and of every later comment. Done
    // after creating, so a failed assignment never loses the issue itself.
    try { gh(['issue', 'edit', url, '--add-assignee', ASSIGNEE]); console.log(`assigned ${ASSIGNEE}`); }
    catch { console.error(`could not assign ${url} to ${ASSIGNEE}`); }
  }
}

try { gh(['label', 'create', LABEL, '--color', 'C2410C', '--description', 'Automatic data refresh', '--force']); } catch {}

const cls = st.ok ? null : (st.failureClass ?? 'error');
if (cls) {
  const body = [
    `**${st.mode} refresh failed** at ${st.checkedAt}: \`${cls}\``,
    '', '```', clean(st.detail), '```',
    st.gate && !st.gate.pass ? `\nGate failures:\n${st.gate.failures.map((f) => `- ${f}`).join('\n')}` : '',
    `\nNothing was committed; the page keeps serving the last good data${cls === 'gate_failed' ? '' : ' and shows a banner for this class'}.`,
    `Run: ${run}`,
    cls === 'upgrade_detected' ? '\nNext: follow README "Accepting a network upgrade". This issue does not close itself.' : '',
    cls === 'source_unavailable' ? '\nNext: if the provider is gone for good, point INDEXER_URL (and INDEXER_AUTH_HEADER / INDEXER_AUTH_VALUE) at a replacement; see README "Data source".' : '',
  ].join('\n');
  upsert(TITLES[cls], body);
} else {
  for (const c of AUTO_CLOSE) {
    const i = openIssue(TITLES[c]);
    if (i) { gh(['issue', 'close', String(i.number), '--comment', `Recovered: ${st.mode} refresh succeeded at ${st.checkedAt}. ${run}`]); console.log(`closed #${i.number}`); }
  }
}
if (st.reminder) upsert(TITLES.reminder, `${st.reminder.message}\n\nRun: ${run}`);
// A preset whose family has had no transactions for 3 weekly runs: never swapped
// automatically, so someone has to decide.
// A thin family (fewer than thinFamily members) that would move a preset's fee
// by more than thinFamilySwing: the old value is kept until a person decides.
for (const s of st.swings ?? []) { const i = swingIssue(s, run); upsert(i.title, i.body); }
for (const a of st.alerts ?? []) {
  upsert(`Preset family missing: ${a.id}`, [
    `The family behind preset \`${a.id}\` (${a.family}) has had no transactions in ${a.missingRuns} consecutive weekly windows.`,
    `Family key: \`${a.familyKey}\``,
    '', 'The preset is carried forward unchanged. Decide whether to retire it, or re-pin it to another family (src/presets.json familyKey).',
    `Run: ${run}`,
  ].join('\n'));
}
