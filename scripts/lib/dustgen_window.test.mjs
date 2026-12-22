import { test } from 'node:test';
import assert from 'node:assert/strict';
import { samplingWindow } from './dustgen_window.mjs';

const H = 3_600_000;
const t0 = Date.parse('2026-12-21T18:22:39.454Z');

// Drives the window the way sample() does: a sample every hour, each a few ms late.
const run = (win, from, max = 100) => {
  let n = 0;
  for (let at = from; n < max; at += H + 10) { n++; win.taken(at); if (win.done(at)) break; }
  return n;
};

test('fresh start: SAMPLES=7 hourly stops after 7 samples (the window no longer moves with the clock)', () => {
  const win = samplingWindow([], 6);
  assert.equal(win.end(), null);
  assert.equal(win.done(null), false);
  assert.equal(run(win, t0), 7);
  assert.equal(win.end(), t0 + 6 * H);
});

test('default SAMPLES=25 stops after 25 samples', () => {
  assert.equal(run(samplingWindow([], 24), t0), 25);
});

test('resume: the first saved sample fixes the window', () => {
  const saved = [{ at: new Date(t0).toISOString() }, { at: new Date(t0 + H).toISOString() }];
  const win = samplingWindow(saved, 6);
  assert.equal(win.end(), t0 + 6 * H);
  assert.equal(win.done(t0 + H), false);
  win.taken(t0 + 5 * H); // a later sample does not move it
  assert.equal(win.end(), t0 + 6 * H);
  assert.equal(win.done(t0 + 6 * H), true);
});

test('resume after the window: already done', () => {
  const win = samplingWindow([{ at: new Date(t0).toISOString() }], 6);
  assert.equal(win.done(t0 + 7 * H), true);
});
