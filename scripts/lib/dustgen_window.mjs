// The DUST-generation sampler's window: runHours from the first sample. On a resume the first
// saved sample fixes it; on a fresh start it is fixed when the first sample is taken. Before
// that there is no end, and nothing can be done.
export function samplingWindow(saved, runHours) {
  let firstAt = saved.length ? Date.parse(saved[0].at) : null;
  const end = () => (firstAt == null ? null : firstAt + runHours * 3_600_000);
  return {
    end,
    taken(atMs) { if (firstAt == null) firstAt = atMs; },
    done(lastMs) { return lastMs != null && firstAt != null && lastMs >= end(); },
  };
}
