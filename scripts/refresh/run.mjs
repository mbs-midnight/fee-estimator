// run.mjs -- the scheduled refresh. Modes:
//
//   daily   schema preflight; tip parameters (upgrade check); 24 parameter
//           samples across the last day (~600 blocks apart). Rewrites
//           data/mainnet_params.json, data/regimes.json and src/params.json only
//           if something material changed (a governance parameter, the dominant
//           resource, settled/unsettled, or the day's median price by > 1%).
//   weekly  daily, then scan the latest 6,000 blocks and gate the scan. Each
//           preset is pinned to a family: it updates from that family's median
//           if the family has >= 50 members that pass the per-family gate and
//           the fee moved > 2%; with fewer it is carried forward unchanged.
//           A family under 20 whose median would move a fee > 25% is held
//           (old value kept) and opens a "large swing on a thin family" issue.
//           On any gate failure nothing is kept.
//
// Always writes data/scan/refresh_status.json for the workflow, which commits,
// pushes the heartbeat and opens issues from it. Exits 1 on a failure.
//
// Usage: node scripts/refresh/run.mjs daily|weekly [--force]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gql, decodeParams, summarizeParams, indexerLabel, source, stats, UpgradeDetected, SourceUnavailable } from '../lib/chain.mjs';
import { checkSchema } from './schema.mjs';
import { summarizeSamples, nextRegimes, materialChange, gate, updatePresets, sourceEndReminder, THRESHOLDS } from './lib.mjs';
import { buildParams } from './build_params.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const path = (f) => join(root, f);
const readJson = (f) => JSON.parse(readFileSync(path(f), 'utf8'));
const writeJson = (f, o) => writeFileSync(path(f), JSON.stringify(o, null, 2) + '\n');
const iso = (t) => new Date(t < 1e12 ? t * 1000 : t).toISOString();
const mode = process.argv[2];
const force = process.argv.includes('--force'); // rewrite the snapshot even if nothing material changed
if (!['daily', 'weekly'].includes(mode)) { console.error('usage: run.mjs daily|weekly'); process.exit(2); }
mkdirSync(path('data/scan'), { recursive: true });

const readProxy = () => (existsSync(path('data/inflight_proxy.json')) ? readJson('data/inflight_proxy.json') : null);
const SAMPLES = 24, SAMPLE_SPACING = 600, BLOCK_TIME_SPAN = 1000;
const SCAN_BLOCKS = Number(process.env.REFRESH_SCAN_BLOCKS || 6000); // override only for testing
const status = { mode, ok: false, failureClass: null, detail: null, upgrade: null, checkedAt: new Date().toISOString(), changed: false, reasons: [], requests: {} };
const childRequests = { scan: 0 };

function run(cmd, args) {
  const r = spawnSync(process.execPath, [cmd, ...args], { cwd: root, env: process.env, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    const err = (r.stderr || '') + (r.stdout || '');
    const cls = /SchemaMismatch/.test(err) ? 'schema_mismatch' : /SourceUnavailable/.test(err) ? 'source_unavailable' : /UpgradeDetected/.test(err) ? 'upgrade_detected' : null;
    const e = new Error(`${cmd} exited ${r.status}: ${err.split('\n').filter((l) => /Error|exited|gave up|HTTP/.test(l)).slice(-3).join(' | ').slice(0, 400)}`);
    e.failureClass = cls;
    throw e;
  }
  return r.stdout;
}

async function daily() {
  const committed = readJson('data/mainnet_params.json');
  const regimesFile = readJson('data/regimes.json');
  status.sourceHost = new URL(source().url).host;
  status.source = indexerLabel();
  await checkSchema();

  const tip = (await gql('{ block { height hash timestamp protocolVersion ledgerParameters } }')).block;
  status.tip = { height: tip.height, time: iso(tip.timestamp), protocolVersion: tip.protocolVersion };
  // Average block time over the last BLOCK_TIME_SPAN blocks, from block timestamps (one request).
  const spanFrom = (await gql(`{ block(offset:{height:${tip.height - BLOCK_TIME_SPAN}}) { height timestamp } }`)).block;
  const ms = (t) => (t < 1e12 ? t * 1000 : t);
  const blockTime = { seconds: Math.round((ms(tip.timestamp) - ms(spanFrom.timestamp)) / BLOCK_TIME_SPAN) / 1000, fromHeight: spanFrom.height, toHeight: tip.height, blocks: BLOCK_TIME_SPAN };
  let tipParams;
  try { tipParams = decodeParams(tip.ledgerParameters); }
  catch (e) { throw new UpgradeDetected(`ledgerParameters at block ${tip.height} don't decode with ${committed.decoder}: ${String(e.message).slice(0, 160)}`); }
  if (tip.protocolVersion !== committed.block.protocolVersion) {
    status.upgrade = { from: committed.block.protocolVersion, to: tip.protocolVersion, height: tip.height };
    throw new UpgradeDetected(`protocolVersion changed from ${committed.block.protocolVersion} to ${tip.protocolVersion} (block ${tip.height})`);
  }

  // 24 samples across the last day, 8 per request.
  const heights = Array.from({ length: SAMPLES }, (_, k) => tip.height - k * SAMPLE_SPACING);
  const samples = [];
  for (let i = 0; i < heights.length; i += 8) {
    const hs = heights.slice(i, i + 8);
    const d = await gql(`{ ${hs.map((h, j) => `b${j}: block(offset:{height:${h}}) { height timestamp ledgerParameters }`).join(' ')} }`);
    for (const b of Object.values(d).filter(Boolean)) {
      let p;
      try { p = decodeParams(b.ledgerParameters); } catch (e) { throw new UpgradeDetected(`ledgerParameters at block ${b.height} don't decode: ${String(e.message).slice(0, 120)}`); }
      const fp = p.feePrices;
      samples.push({ height: b.height, time: iso(b.timestamp), price: fp.overallPrice, factors: { read: fp.readFactor, compute: fp.computeFactor, block: fp.blockUsageFactor, write: fp.writeFactor } });
    }
  }
  const tipSummary = summarizeParams(tipParams);
  const sampleSummary = summarizeSamples(samples, tipSummary.cost_dimension_min_ratio);
  const fresh = {
    network: 'mainnet', source: status.source, decoder: committed.decoder,
    block: { height: tip.height, hash: tip.hash, timestamp: tip.timestamp, iso: iso(tip.timestamp), protocolVersion: tip.protocolVersion },
    ledger9Boundary: committed.ledger9Boundary,
    ...tipSummary,
    samples: sampleSummary,
    block_time: blockTime,
    ledgerParametersHex: tip.ledgerParameters,
  };
  const reg = nextRegimes(regimesFile.regimes, sampleSummary);
  status.reasons = [...materialChange(committed, fresh), ...reg.reasons];
  status.live = { medianPrice: sampleSummary.medianPrice, maxPrice: sampleSummary.maxPrice, dominant: sampleSummary.dominant, settledState: sampleSummary.settledState };
  if (force && !status.reasons.length) status.reasons.push('forced rewrite (--force)');
  if (status.reasons.length) {
    writeJson('data/mainnet_params.json', fresh);
    writeJson('data/regimes.json', { ...regimesFile, regimes: reg.regimes });
    writeJson('src/params.json', buildParams(fresh, reg.regimes, readProxy()));
    status.changed = true;
    status.dataAsOf = { height: tip.height, time: iso(tip.timestamp) };
  } else {
    status.dataAsOf = { height: committed.block.height, time: committed.block.iso };
  }
  status.verifiedAt = status.tip.time;
  status.reminder = sourceEndReminder(status.checkedAt, status.sourceHost);
  return { tip, fresh };
}

async function weekly({ tip }) {
  const from = tip.height - SCAN_BLOCKS + 1, to = tip.height;
  const chunk = `l9_${from}_${to}.jsonl`;
  run('scripts/scan_mainnet.mjs', [String(from), String(to)]);
  const ckpt = JSON.parse(readFileSync(path(`data/scan/${chunk}.ckpt.json`), 'utf8'));
  childRequests.scan = ckpt.requests;

  const before = {
    presets: readFileSync(path('src/presets.json'), 'utf8'),
    cited: existsSync(path('data/mainnet_l9_cited.jsonl')) ? readFileSync(path('data/mainnet_l9_cited.jsonl'), 'utf8') : '',
    summary: existsSync(path('data/mainnet_l9_summary.json')) ? readFileSync(path('data/mainnet_l9_summary.json'), 'utf8') : '',
  };
  const restore = () => {
    writeFileSync(path('src/presets.json'), before.presets);
    writeFileSync(path('data/mainnet_l9_cited.jsonl'), before.cited);
    writeFileSync(path('data/mainnet_l9_summary.json'), before.summary);
  };
  run('scripts/analyze_scan.mjs', [chunk]);
  const summary = readJson('data/mainnet_l9_summary.json');
  status.scan = { from, to, transactions: summary.kept, excludingDustOnly: summary.keptExcludingDustOnly, decodeErrors: summary.decodeErrors, failedDropped: summary.failedDropped,
    modelVsExactMaxSpeck: summary.fees?.modelVsExactAbsSpeck?.max, exactVsChargedP99: summary.fees?.exactVsCharged?.p99, exactVsChargedMax: summary.fees?.exactVsCharged?.max };
  const g = gate(summary);
  status.gate = g;

  // The page's 'seconds in flight' default: mainnet p90 for contract calls from
  // this window's ctime -> block gap. Rewritten (and params.json rebuilt) when it
  // moves by 1 s or more.
  const call = summary.ctimeGap?.call;
  if (g.pass && call?.n >= 50) {
    const prev = readProxy();
    if (!prev || Math.abs(prev.p90S - call.p90S) >= 1) {
      writeJson('data/inflight_proxy.json', { ...(prev ?? {}), p90S: call.p90S, medianS: call.medianS, n: call.n, window: [from, to], measuredAt: status.checkedAt, source: 'weekly refresh, 6,000-block window' });
      writeJson('src/params.json', buildParams(readJson('data/mainnet_params.json'), readJson('data/regimes.json').regimes, readProxy()));
      status.changed = true;
      status.reasons.push(`in-flight p90 for calls ${prev?.p90S ?? 'unset'} -> ${call.p90S} s`);
    }
  }
  if (!g.pass) { restore(); const e = new Error(`gate failed: ${g.failures.join('; ')}`); e.failureClass = 'gate_failed'; throw e; }

  // Presets, family by family (scripts/refresh/lib.mjs updatePresets).
  const rows = readFileSync(path('data/scan/shapes_mainnet_l9.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const prevStatePath = path('data/scan/preset_state.prev.json');
  const prevState = existsSync(prevStatePath) ? JSON.parse(readFileSync(prevStatePath, 'utf8')) : {};
  const params = readJson('src/params.json');
  const u = updatePresets(JSON.parse(before.presets), rows, prevState, {
    price: params.minBlockPrice, factors: params.scenarios.find((x) => x.current).factors, now: status.checkedAt, window: [from, to],
  });
  status.presets = u.perPreset;
  status.familyGate = u.familyGate;
  status.alerts = u.alerts;
  status.swings = u.swings;
  writeJson('data/scan/preset_state.json', u.state);
  if (!u.familyGate.pass) { restore(); const e = new Error(`family gate failed: ${u.familyGate.failures.join('; ')}`); e.failureClass = 'gate_failed'; throw e; }
  if (u.changed) {
    writeJson('src/presets.json', u.presets);
    // Cited rows: the ones the presets now point at (new sources replace old).
    const keep = new Set(u.presets.presets.map((p) => p.source.hash));
    const old = before.cited.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => keep.has(r.hash));
    const merged = [...old, ...u.citedRows.filter((r) => !old.some((o) => o.hash === r.hash))];
    writeFileSync(path('data/mainnet_l9_cited.jsonl'), merged.map((r) => JSON.stringify(r)).join('\n') + '\n');
    status.changed = true;
    status.reasons.push(...u.reasons.map((r) => `preset ${r}`));
  } else {
    restore(); // nothing material: keep the committed presets, cited rows and summary
  }
}

let exitCode = 0;
try {
  const d = await daily();
  if (mode === 'weekly') await weekly(d);
  status.ok = true;
} catch (e) {
  exitCode = 1;
  status.failureClass = e.failureClass ?? (e instanceof SourceUnavailable ? 'source_unavailable' : null);
  status.detail = String(e.message ?? e).slice(0, 600);
  console.error(`refresh ${mode} failed [${status.failureClass ?? 'unclassified'}]: ${status.detail}`);
}
status.requests = { daily: stats.requests, scan: childRequests.scan, total: stats.requests + childRequests.scan, retries: stats.retries };
status.thresholds = THRESHOLDS;
writeJson('data/scan/refresh_status.json', status);
console.log(JSON.stringify({ ok: status.ok, failureClass: status.failureClass, changed: status.changed, reasons: status.reasons, requests: status.requests }, null, 2));
process.exit(exitCode);
