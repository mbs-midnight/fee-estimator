// copy.js -- generated sentences for the fee-scenario section.

export const DIM_LABEL = { read: 'disk reads', compute: 'compute', block: 'block space', write: 'state writes' };
const PLURAL = { read: true, write: true };
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const range = (a, b) => {
  const [da, ma] = day(a).split(' '), [db, mb] = day(b).split(' ');
  return ma === mb ? `from ${da} to ${db} ${mb}` : `from ${day(a)} to ${day(b)}`;
};
const timesWord = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

// "Mainnet has switched once already: block space was the bottleneck from 8 to
// 22 Nov, then state writes." Built from the regime history (settled regimes
// only), showing at most the `keep` most recent switches. Empty if none yet.
export function switchHistory(regimes, keep = 2) {
  const settled = regimes.filter((r) => r.settled);
  const switches = settled.length - 1;
  if (switches < 1) return '';
  const shown = settled.slice(-(Math.min(switches, keep) + 1));
  const past = shown.slice(0, -1).map((r, i) => {
    const to = shown[i + 1].from;
    const verb = PLURAL[r.dominant] ? 'were' : 'was';
    return i === 0 ? `${DIM_LABEL[r.dominant]} ${verb} the bottleneck ${range(r.from, to)}` : `${DIM_LABEL[r.dominant]} ${range(r.from, to)}`;
  });
  const now = DIM_LABEL[shown[shown.length - 1].dominant];
  return `Mainnet has switched ${timesWord(switches)} already: ${past.join(', ')}, then ${now}.`;
}

// The object of "so ... costs about X DUST" for a scenario's dominant resource.
export function fullBlockPhrase(dominant) {
  switch (dominant) {
    case 'write': return 'a full block of state writes costs';
    case 'block': return 'filling a whole block’s space costs';
    case 'read': return 'filling a whole block’s reads costs';
    case 'compute': return 'filling a whole block’s compute costs';
    default: return `a full block of ${DIM_LABEL[dominant] ?? dominant} costs`;
  }
}
