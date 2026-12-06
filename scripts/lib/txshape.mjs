// txshape.mjs -- structure of a ledger-9 transaction, parsed from
// Transaction.toString(false) of @midnightntwrk/ledger-v9 1.0.2.
//
// The wasm API does not expose per-segment costs, but the debug print carries
// each transcript's declared gas (read_time, compute_time, bytes_written,
// bytes_deleted) and which segment it runs in. That is enough to check the
// 9.1.0.1 per-segment write netting against tx.cost().
//
// Segments: a call's guaranteed_transcript runs in segment 0; its
// fallible_transcript runs in the segment numbered by its intent's key
// (ledger/src/structure.rs fold_intents_by_segment). Unshielded offers follow
// the same rule.

const DUR = { s: 1e12, ms: 1e9, 'µs': 1e6, 'μs': 1e6, ns: 1e3, ps: 1 };
const dur = (v, u) => Number(v) * DUR[u];

export function parseTx(s) {
  const lines = s.split('\n');
  const out = {
    intents: 0,
    calls: [],          // { intent, entry, g: gas|null, f: gas|null, claimedCalls, logs }
    deploys: 0,
    maintenance: 0,
    guaranteedUnshieldedOffers: 0,
    fallibleUnshieldedOffers: 0,
    unshieldedInputs: 0,
    unshieldedOutputs: 0,
    dustSpends: 0,
    dustRegistrations: 0,
    shieldedInputs: (s.match(/<shielded input /g) || []).length,
    shieldedOutputs: (s.match(/<shielded output /g) || []).length,
    shieldedGuaranteed: /guaranteed_coins: Some/.test(s),
    shieldedFallible: /fallible_coins: \{\s*[^}\s]/.test(s),
  };
  let intent = null, call = null, seg = null, gas = null, inClaimed = false, inRegs = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if ((m = l.match(/^ {8}(\d+): Intent \{/))) { intent = Number(m[1]); out.intents++; continue; }
    if (/ContractDeploy\b|^\s*Deploy ContractState/.test(l)) out.deploys++;
    if (/MaintenanceUpdate\b|^\s*Maintenance(Update)? \{/.test(l)) out.maintenance++;
    if (/guaranteed_unshielded_offer: Some/.test(l)) out.guaranteedUnshieldedOffers++;
    if (/fallible_unshielded_offer: Some/.test(l)) out.fallibleUnshieldedOffers++;
    if (/^\s*UtxoSpend \{/.test(l)) out.unshieldedInputs++;
    if (/^\s*UtxoOutput \{/.test(l)) out.unshieldedOutputs++;
    if (/^\s*DustSpend \{/.test(l)) out.dustSpends++;
    if (/^\s*registrations: \[\s*$/.test(l)) inRegs = true;
    else if (inRegs && /^\s*\],?\s*$/.test(l)) inRegs = false;
    else if (inRegs && /^\s*DustRegistration \{/.test(l)) out.dustRegistrations++;
    if ((m = l.match(/^\s*entry_point: (.+),$/))) {
      call = { intent, entry: m[1], g: null, f: null, claimedCalls: 0, logs: 0 };
      out.calls.push(call);
      continue;
    }
    if (!call) continue;
    if (/guaranteed_transcript: Some\(/.test(l)) seg = 'g';
    else if (/fallible_transcript: Some\(/.test(l)) seg = 'f';
    if (/^\s*gas: RunningCost \{/.test(l) && seg) { gas = { read_time: 0, compute_time: 0, bytes_written: 0, bytes_deleted: 0 }; call[seg] = gas; continue; }
    if (gas) {
      if ((m = l.match(/^\s*(read_time|compute_time): ([0-9.]+)(s|ms|µs|μs|ns|ps),/))) gas[m[1]] = dur(m[2], m[3]);
      else if ((m = l.match(/^\s*(bytes_written|bytes_deleted): (\d+),/))) gas[m[1]] = Number(m[2]);
      else if (/^\s*\},/.test(l)) gas = null;
      continue;
    }
    if (/^\s*claimed_contract_calls: \{\s*$/.test(l)) { inClaimed = true; continue; }
    if (/^\s*claimed_contract_calls: \{\},?$/.test(l)) continue;
    if (inClaimed) {
      if (/^\s*ClaimedContractCallsValue\(/.test(l)) call.claimedCalls++;
      else if (/^ {32}\},?$/.test(l) || /^\s*shielded_mints:/.test(l)) inClaimed = false;
    }
    if (/^\s*log,\s*$/.test(l) && seg) call.logs++;
  }
  return out;
}

// Per-segment net bytes written from the transcripts alone, the 9.1.0.1 way
// (each segment netted against its own deletions) and the pre-9.1.0.1 way
// (guaranteed and all fallible summed, then netted once).
export function transcriptNetting(shape) {
  const seg = new Map();
  const add = (k, g) => {
    const e = seg.get(k) ?? { w: 0, d: 0 };
    e.w += g.bytes_written; e.d += g.bytes_deleted;
    seg.set(k, e);
  };
  for (const c of shape.calls) {
    if (c.g) add(0, c.g);
    if (c.f) add(c.intent, c.f);
  }
  let perSegment = 0, w = 0, d = 0;
  for (const e of seg.values()) { perSegment += Math.max(0, e.w - e.d); w += e.w; d += e.d; }
  const fallible = [...seg.entries()].filter(([k]) => k !== 0).map(([k, e]) => ({ segment: k, ...e }));
  return { perSegment, pooled: Math.max(0, w - d), segments: Object.fromEntries(seg), fallible };
}

export function classify(shape, kind) {
  if ((shape.deploys > 0 || /ContractDeploy/.test(kind ?? '')) && shape.calls.length === 0) return 'deploy';
  if (shape.calls.length > 0) {
    const claimed = shape.calls.some((c) => c.claimedCalls > 0);
    const logs = shape.calls.some((c) => c.logs > 0);
    const fallible = shape.calls.some((c) => c.f);
    return ['call', claimed ? 'c2c' : null, logs ? 'event' : null, fallible ? 'fallible' : null].filter(Boolean).join('+');
  }
  if (shape.maintenance > 0) return 'maintenance';
  if (shape.dustRegistrations > 0 && shape.unshieldedInputs > 0) return 'dust_registration';
  if (shape.shieldedGuaranteed || shape.shieldedFallible) return shape.unshieldedInputs ? 'shielded+unshielded' : 'shielded';
  if (shape.unshieldedInputs > 0) return shape.fallibleUnshieldedOffers ? 'transfer_fallible' : 'transfer_guaranteed';
  if (shape.dustSpends > 0) return 'dust_spend_only';
  return kind;
}

// Family key: what a preset is pinned to across weekly windows.
//   contract calls   call:<address>/<entryPoint>[+<address>/<entryPoint>...]:<segment>
//                    (from the indexer's contractActions, in transaction order).
//                    segment is fallible if any call has a fallible transcript,
//                    else guaranteed. The same entry point can do very different
//                    work in each (mintShadow: segment follows payload size), so
//                    the two are separate families.
//   everything else  a shape key, e.g. transfer:1in-2out:guaranteed,
//                    shielded:1in-2out:fallible, deploy
export const callSegment = (shape) => ((shape.calls ?? []).some((c) => c.f) ? 'fallible' : 'guaranteed');

export function familyKey(shape, actions = []) {
  const calls = actions.filter((a) => a.__typename === 'ContractCall');
  if (calls.length) {
    return {
      key: 'call:' + calls.map((a) => `${a.address}/${a.entryPoint}`).join('+') + ':' + callSegment(shape),
      label: (shape.calls?.length ? shape.calls.map((c) => c.entry) : calls.map((a) => a.entryPoint)).join(' + ') + ` (${callSegment(shape)})`,
    };
  }
  if (actions.some((a) => a.__typename === 'ContractDeploy') || shape.deploys > 0) return { key: 'deploy', label: 'contract deployment' };
  if (actions.some((a) => a.__typename === 'ContractUpdate') || shape.maintenance > 0) return { key: 'maintenance', label: 'contract maintenance update' };
  if (shape.dustRegistrations > 0) return { key: 'dust_registration', label: 'DUST registration' };
  if (shape.shieldedGuaranteed || shape.shieldedFallible) {
    const seg = shape.shieldedFallible ? 'fallible' : 'guaranteed';
    return { key: `shielded:${shape.shieldedInputs}in-${shape.shieldedOutputs}out:${seg}`, label: `shielded transfer, ${shape.shieldedInputs} in / ${shape.shieldedOutputs} out, ${seg}` };
  }
  if (shape.unshieldedInputs > 0) {
    const seg = shape.fallibleUnshieldedOffers ? 'fallible' : 'guaranteed';
    return { key: `transfer:${shape.unshieldedInputs}in-${shape.unshieldedOutputs}out:${seg}`, label: `unshielded transfer, ${shape.unshieldedInputs} in / ${shape.unshieldedOutputs} out, ${seg}` };
  }
  if (shape.dustSpends > 0) return { key: 'dust_spend_only', label: 'DUST spend only' };
  return { key: 'other', label: 'other' };
}
