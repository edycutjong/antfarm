import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarize } from '../scripts/race.mjs';

test('race evidence totals are recomputed from the stored per-model rows, never typed', () => {
  const ev = JSON.parse(readFileSync(new URL('../evidence/race-2026-12-05.json', import.meta.url), 'utf8'));
  const again = summarize({ race: ev.race, ants: ev.ants, steps: ev.steps });
  assert.deepEqual(again.totals, ev.totals);
  assert.equal(ev.per_model.length, 3);
  assert.equal(new Set(ev.per_model.map((a) => a.provider)).size, 3); // three providers through one Gateway
  assert.ok(ev.per_model.every((a) => a.in_tokens > 0 && a.out_tokens > 0));
  assert.equal(ev.steps.length, ev.ants.reduce((s, a) => s + a.steps, 0)); // every step persisted
  assert.ok(ev.ants.every((a) => a.steps <= 15));
});
