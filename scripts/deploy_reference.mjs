// deploy_reference.mjs -- the deploy presets as three fixed references.
//
// A deployment pays for the contract's whole initial state (bytes written);
// read, compute and churn are the same for every deploy. Mainnet deploys
// cluster by that size, so one median swings with whichever contracts land in
// a window (10.69 -> 2.03 DUST in the 2026-12-07 refresh, from 5 deploys).
// Instead: small, medium and large, each the real deploy closest to its
// cluster's mean bytes written (ties: the earlier one). The weekly refresh
// leaves them alone (refresh.fixed); re-run this by hand to change them.
//
// Input: data/deploys_l9.jsonl, one costed scan row per mainnet deploy.
// Writes deploy_small, deploy_medium and deploy_large in src/presets.json, in
// place of the single deploy preset ("deploy" stays an alias for medium:
// src/estimate.js PRESET_ALIASES).
//
// Usage: node scripts/deploy_reference.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIMS = ['read_time', 'compute_time', 'block_usage', 'bytes_written', 'bytes_churned'];

// Clusters by bytes written. Deploys between them (one so far, 13,323 B) belong to none.
export const DEPLOY_SIZES = [
  { id: 'deploy_small', size: 'small', label: 'Contract deployment, small', min: 0, max: 10_000 },
  { id: 'deploy_medium', size: 'medium', label: 'Contract deployment, medium', min: 18_000, max: 28_000 },
  { id: 'deploy_large', size: 'large', label: 'Contract deployment, large', min: 28_000, max: Infinity },
];

export function deployClusters(rows) {
  const ok = rows.filter((r) => r.result === 'SUCCESS' && /ContractDeploy/.test(r.kind));
  const clusters = DEPLOY_SIZES.map((s) => {
    const members = ok.filter((r) => r.abs.bytes_written >= s.min && r.abs.bytes_written < s.max).sort((a, b) => a.height - b.height);
    const mean = members.reduce((a, r) => a + r.abs.bytes_written, 0) / members.length;
    const source = members.reduce((best, r) => (Math.abs(r.abs.bytes_written - mean) < Math.abs(best.abs.bytes_written - mean) ? r : best), members[0]);
    return { ...s, members, mean, source };
  });
  const unassigned = ok.filter((r) => !clusters.some((c) => c.members.includes(r)));
  return { clusters, unassigned, n: ok.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const presets = JSON.parse(readFileSync(join(root, 'src/presets.json'), 'utf8'));
  const rows = readFileSync(join(root, 'data/deploys_l9.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const { clusters, unassigned, n } = deployClusters(rows);
  const at = presets.presets.findIndex((p) => p.id === 'deploy' || p.id.startsWith('deploy_'));
  const old = presets.presets[at];
  const lim = presets.blockLimits, fmt = (x) => Math.round(x).toLocaleString('en-US');
  const heights = rows.map((r) => r.height);
  const made = clusters.map((c) => {
    const s = c.source;
    return {
      id: c.id, label: c.label, group: old.group,
      source: {
        net: 'mainnet', height: s.height, hash: s.hash, bytes: s.bytes, bytesWritten: s.abs.bytes_written, kind: s.kind, class: 'deploy',
        familySize: c.members.length, feeSpeck: s.fee, exactFeeSpeck: s.exactFee, price: s.price, factors: s.factors, time: s.time,
      },
      frac: Object.fromEntries(DIMS.map((d) => [d, s.abs[d] / lim[d]])),
      note: `Reference ${c.size} deployment: of ${c.members.length} mainnet deploys writing ${fmt(Math.min(...c.members.map((r) => r.abs.bytes_written)))}–${fmt(Math.max(...c.members.map((r) => r.abs.bytes_written)))} B of initial state (mean ${fmt(c.mean)} B), the one closest to the mean. A deployment's fee scales with the contract's initial state.`,
      familyKey: 'deploy', familyLabel: 'contract deployment',
      status: { state: 'reference', updatedAt: new Date().toISOString().slice(0, 10), window: [Math.min(...heights), Math.max(...heights)], familyCount: c.members.length },
      refresh: { fixed: true, size: c.size, bytesWrittenRange: [c.min, Number.isFinite(c.max) ? c.max : null], members: c.members.map((r) => r.height) },
    };
  });
  presets.presets.splice(at, presets.presets.filter((p) => p.id === 'deploy' || p.id.startsWith('deploy_')).length, ...made);
  writeFileSync(join(root, 'src/presets.json'), JSON.stringify(presets, null, 2) + '\n');
  console.log(JSON.stringify({ deploys: n, clusters: clusters.map((c) => ({ id: c.id, members: c.members.map((r) => [r.height, r.abs.bytes_written]), mean: Math.round(c.mean), source: c.source.height })), unassigned: unassigned.map((r) => [r.height, r.abs.bytes_written]) }));
}
