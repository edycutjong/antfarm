// AX report over the real stored midpoint race (evidence/race-2026-12-05.json, read back from Netlify Database),
// plus a synthetic "after" race to check the cheapest-good-enough and cost-per-success math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReport, raceSummary, outcomeLabel, cheapestGoodEnough, costPerSuccess } from '../src/report.mjs';

const ev = JSON.parse(readFileSync(new URL('../evidence/race-2026-12-05.json', import.meta.url), 'utf8'));
const tasks = JSON.parse(readFileSync(new URL('../data/tasks.json', import.meta.url), 'utf8'));
const task = tasks['acme-custom-domain'];
const gold = task.gold_urls;
const pages = [{ path: '/acme/guides/custom-domains-v1', orphan: true }, { path: '/acme/networking/tls', orphan: false }];

test('race summary: totals equal the stored rows, nobody survived, wrong answers split by grade reason', () => {
  const s = raceSummary(ev);
  assert.equal(s.totals.steps, ev.totals.steps);
  assert.equal(s.totals.in_tokens, ev.totals.in_tokens);
  assert.equal(s.totals.out_tokens, ev.totals.out_tokens);
  assert.equal(s.totals.est_usd, ev.totals.est_usd);
  assert.deepEqual(s.survivors, []);
  assert.deepEqual(s.lines.map((l) => l.label), ['outdated values', 'outdated values', 'outdated values']); // no task given: stored reason
  const f = raceSummary(ev, task);
  assert.deepEqual(f.lines.map((l) => l.label), ['missing 2 of 4 facts', 'missing 2 of 4 facts', 'missing 1 of 4 facts']);
  assert.deepEqual(f.lines.find((l) => l.ant === 'top').facts.missing, ['ingress.acme-cloud.example']);
  assert.ok(f.lines.every((l) => l.facts.stale.length > 0));
  assert.equal(outcomeLabel({ outcome: 'wrong', grade_reason: 'missing CNAME; cited x' }), 'incomplete answer');
  assert.equal(outcomeLabel({ outcome: 'capped' }), 'cost cap');
  assert.equal(outcomeLabel({}), 'running');
  const mid = s.lines.find((l) => l.ant === 'mid');
  assert.deepEqual(mid.dead_ends.map((d) => [d.n, d.kind, d.path]), [[3, 'empty_js', '/acme/networking/custom-domains'], [4, 'not_found', '/llms.txt']]);
});

test('no solve → no "cheapest good enough" and no cost per success (never invented)', () => {
  const r = buildReport(ev, [], { pages, gold, task });
  assert.equal(r.cheapest_good_enough, null);
  for (const c of r.cost_per_success) { assert.equal(c.solved, 0); assert.equal(c.per_success, null); }
});

test('fixes are ranked by ant deaths; a gold page an ant cited is never blamed', () => {
  const { fixes } = buildReport(ev, [], { pages, gold, task });
  const byKey = Object.fromEntries(fixes.map((f) => [f.kind + ':' + f.path, f]));
  assert.equal(byKey['empty_js:/acme/networking/custom-domains'].deaths, 2);
  assert.equal(byKey['llms_txt:/llms.txt'].deaths, 2);
  assert.equal(byKey['stale:/acme/guides/custom-domains-v1'].deaths, 2);
  assert.match(byKey['stale:/acme/guides/custom-domains-v1'].why, /no page links to it/);
  assert.equal(byKey['dead_link:/acme/networking/dns-records'].deaths, 1);
  assert.ok(!fixes.some((f) => f.path === '/acme/networking/tls'), 'tls is a gold page');
  assert.ok(fixes.length <= 5);
  for (let i = 1; i < fixes.length; i++) assert.ok(fixes[i - 1].deaths >= fixes[i].deaths);
});

test('cheapest good enough = lowest estimated cost among solved runs; cost per success = spend / solves', () => {
  const after = structuredClone(ev);
  after.race = { ...after.race, id: 'after', site_slug: 'acme+llms' };
  after.ants = after.ants.map((a) => ({ ...a, outcome: a.ant === 'mid' ? 'wrong' : 'solved', grade_reason: 'all 4 facts present' }));
  const r = buildReport(ev, [after], { pages, gold });
  assert.equal(r.cheapest_good_enough.model, 'gpt-5-nano');
  assert.equal(r.cheapest_good_enough.race, 'after');
  const nano = r.cost_per_success.find((c) => c.model === 'gpt-5-nano');
  assert.equal(nano.runs, 2); assert.equal(nano.solved, 1);
  assert.equal(nano.per_success, +(2 * 0.0004879).toFixed(6));
  assert.equal(cheapestGoodEnough([]), null);
  assert.deepEqual(costPerSuccess([]), { runs: 0, solved: 0, est_usd: 0, per_success: null });
});

test('a stored error status is carried into the report: a bot-wall 403 reads 403, recorded 404s stay 404', () => {
  const raceOf = (note) => ({
    race: { id: 'r', task_id: 'acme-custom-domain', mode: 'seed', status: 'done' },
    ants: [{ ant: 'cheap', model: 'gpt-5-nano', provider: 'openai', outcome: 'wrong', steps: 1, in_tokens: 10, out_tokens: 1, cached_tokens: 0, est_usd: 0.001, answer: 'x', cited_url: '', grade_reason: 'missing' }],
    steps: [{ ant: 'cheap', n: 1, tool: 'open', arg: 'https://a.example/acme/x', result_kind: 'dead_link', note, in_tokens: 10, out_tokens: 1, ms: 1, at: '2026-12-05T00:00:00Z', path: '/acme/x' }],
  });
  const d403 = raceSummary(raceOf('dead link (403)'), task).lines[0].dead_ends[0];
  assert.deepEqual([d403.label, d403.status], ['403: dead link', 403]);
  const d404 = raceSummary(raceOf('dead link (404)'), task).lines[0].dead_ends[0];
  assert.equal(d404.label, '404: dead link');
  assert.equal(raceSummary(raceOf(''), task).lines[0].dead_ends[0].label, '404: dead link'); // older rows without a number
  const fix = buildReport(raceOf('dead link (403)'), [], { pages: [], gold, task }).fixes.find((f) => f.kind === 'dead_link');
  assert.equal(fix.why, 'the page returns 403');
});
