// The live-race gate is a pure rule over database rows: every refusal says why, in plain words, and spends nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, worstCaseUsd, capsSumUsd, RESERVE_MARGIN, liveCaps, findOption, LIVE_OPTIONS } from '../src/live.mjs';

const open = { live_enabled: true, per_ip_daily: 1, global_daily: 5, est_usd_cap: 0.2, est_usd_spent: 0, note: null };
const R = worstCaseUsd();

test('kill switch off: closed, with the stored note when there is one', () => {
  const d = decide({ budget: { ...open, live_enabled: false }, usedToday: 0, ipUsedToday: 0, reserve: R });
  assert.deepEqual([d.ok, d.reason], [false, 'closed']);
  assert.match(d.message, /closed for now/);
  assert.equal(decide({ budget: { ...open, live_enabled: false, note: 'Opens Tue.' }, usedToday: 0, ipUsedToday: 0, reserve: R }).message, 'Opens Tue.');
});

test('open and under every cap: ok', () => {
  assert.equal(decide({ budget: open, usedToday: 4, ipUsedToday: 0, reserve: R }).ok, true);
});

test('per-connection daily cap, global daily cap and the demo budget each refuse, in that checking order of cause', () => {
  assert.equal(decide({ budget: open, usedToday: 1, ipUsedToday: 1, reserve: R }).reason, 'per_ip');
  assert.equal(decide({ budget: open, usedToday: 5, ipUsedToday: 0, reserve: R }).reason, 'global');
  const b = decide({ budget: { ...open, est_usd_spent: 0.2 - R + 0.001 }, usedToday: 0, ipUsedToday: 0, reserve: R });
  assert.equal(b.reason, 'budget');
  assert.match(b.message, /cannot cover another race/);
  assert.match(decide({ budget: { ...open, global_daily: 0 }, usedToday: 0, ipUsedToday: 0, reserve: R }).message, /paused/);
  // exactly enough room is still ok
  assert.equal(decide({ budget: { ...open, est_usd_spent: 0.2 - R }, usedToday: 0, ipUsedToday: 0, reserve: R }).ok, true);
});

test('the reserve = the sum of the per-ant live caps + 15 % for the step an ant may finish past its cap, and live caps never exceed the measured-race caps', async () => {
  const tiers = (await import('../data/tiers.json', { with: { type: 'json' } })).default;
  assert.ok(Math.abs(capsSumUsd() - Object.values(liveCaps()).reduce((s, x) => s + x, 0)) < 1e-12);
  assert.ok(Math.abs(R - capsSumUsd() * RESERVE_MARGIN) < 1e-12 && RESERVE_MARGIN === 1.15);
  for (const a of tiers.ants) assert.ok(a.live_usd_cap <= a.usd_cap, a.ant);
});

test('live options point at preset tasks that exist; unknown ids are refused', async () => {
  const tasks = (await import('../data/tasks.json', { with: { type: 'json' } })).default;
  for (const o of LIVE_OPTIONS) assert.ok(tasks[o.task], o.id);
  assert.equal(findOption('https://evil.example/'), null);
  assert.ok(findOption('acme'));
});

test('live per-ant caps cover what each model spent in the recorded race, so a live run cannot contradict the replay by hitting its cap', async () => {
  const ev = (await import('../evidence/race-2026-12-05.json', { with: { type: 'json' } })).default;
  const caps = liveCaps();
  for (const a of ev.ants) assert.ok(caps[a.ant] >= Number(a.est_usd), `${a.ant} (${a.model}): live cap $${caps[a.ant]} < recorded $${a.est_usd}`);
});
