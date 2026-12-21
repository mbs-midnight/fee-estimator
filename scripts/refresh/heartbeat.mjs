// heartbeat.mjs -- build last_checked.json for the `heartbeat` branch from this
// run's data/scan/refresh_status.json and the previous heartbeat (if any).
//
// Usage: node scripts/refresh/heartbeat.mjs <previous.json|-> <out.json>
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [prevPath, outPath] = process.argv.slice(2);
const st = JSON.parse(readFileSync('data/scan/refresh_status.json', 'utf8'));
const prev = prevPath && prevPath !== '-' && existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : {};

// Error text can echo a response body; strip anything URL- or token-shaped.
const clean = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/(project_id|token|key|auth)[=:]\s*\S+/gi, '$1=<redacted>').slice(0, 300);

const status = st.ok ? 'ok' : (st.failureClass ?? 'error');
const hb = {
  checkedAt: st.checkedAt,
  mode: st.mode,
  status,
  detail: st.ok ? null : clean(st.detail),
  lastOkAt: st.ok ? st.checkedAt : (prev.lastOkAt ?? null),
  lastOkTip: st.ok ? (st.tip ?? null) : (prev.lastOkTip ?? null),
  // Start of the current failure streak of this class.
  failingSince: st.ok ? null : (prev.status === status ? prev.failingSince : st.checkedAt),
  dataAsOf: st.dataAsOf ?? prev.dataAsOf ?? null,
  // protocolVersion change behind an upgrade_detected status: { from, to, height }.
  upgrade: st.ok ? null : (st.upgrade ?? null),
  live: st.live ?? prev.live ?? null,
  changed: st.changed,
  reminder: st.reminder ?? null,
  requests: st.requests,
  runUrl: process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
};
writeFileSync(outPath, JSON.stringify(hb, null, 2) + '\n');
console.log(`heartbeat: ${status}${hb.failingSince ? ` since ${hb.failingSince}` : ''}`);
