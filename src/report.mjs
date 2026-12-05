// AX report: everything here is computed from stored race rows (races, ants, steps). Nothing is typed by hand.
// - outcome labels: the stored outcome is never changed; "wrong" is split for display by its stored grade reason.
// - cost per success: est. USD of the runs divided by the number of solved runs (tokens x list price; "estimated").
// - cheapest model that's good enough: the solved run with the lowest estimated cost, across the races given.
// - fixes: every dead end an ant met, ranked by ant deaths (ants that hit it and did not solve the task).
import { canonPath, factCheck } from './grade.mjs';

/** Dead ends, in plain words. A step whose result_kind is here hurt the ant that took it. */
/** A stored error row keeps its real status: the step note reads "dead link (403)". Recorded 404s have no such number to parse and stay 404. */
export const statusOfStep = (s) => Number(/\((\d{3})\)/.exec(s?.note ?? '')?.[1]) || 404;
export const DEAD_ENDS = {
  empty_js: { label: '0 words without JavaScript', short: 'JS-only' },
  dead_link: { label: '404: dead link', short: '404' },
  not_found: { label: '404: page does not exist', short: '404' },
  loop: { label: 'loop: same action 3 times', short: 'loop' },
  no_hits: { label: 'search found nothing', short: 'no hits' },
};

export function outcomeLabel(ant, facts = null) {
  const o = ant.outcome;
  if (!o) return 'running';
  if (o === 'solved') return 'solved';
  if (o === 'wrong' && facts) return `missing ${facts.missing.length} of ${facts.total} facts`;
  if (o === 'wrong') return /outdated/.test(ant.grade_reason || '') ? 'outdated values' : 'incomplete answer';
  return { out_of_steps: 'out of steps', gave_up: 'gave up', capped: 'cost cap', error: 'error' }[o] ?? o;
}

const pathOfStep = (s) => s.path || (s.arg ? canonPath(s.arg) : '');
const usd = (a) => Number(a.est_usd) || 0;

/** One race → per-ant lines + totals. `ants`/`steps` as returned by getRace; `task` (gold facts) adds the fact check. */
export function raceSummary({ race, ants, steps }, task = null) {
  const lines = ants.map((a) => {
    const facts = task && a.outcome && a.outcome !== 'capped' && a.outcome !== 'error' ? { ...factCheck(task, a.answer), total: task.gold_facts.length } : null;
    const mine = steps.filter((s) => s.ant === a.ant);
    const deaths = mine.filter((s) => DEAD_ENDS[s.result_kind]).map((s) => ({ n: s.n, kind: s.result_kind, path: pathOfStep(s), label: s.result_kind === 'dead_link' ? `${statusOfStep(s)}: dead link` : DEAD_ENDS[s.result_kind].label, status: s.result_kind === 'dead_link' ? statusOfStep(s) : undefined }));
    return {
      ant: a.ant, model: a.model, provider: a.provider, outcome: a.outcome ?? null, label: outcomeLabel(a, facts), facts,
      solved: a.outcome === 'solved', hops: a.steps || mine.length, in_tokens: a.in_tokens, out_tokens: a.out_tokens,
      est_usd: usd(a), cited: a.cited_url ? canonPath(a.cited_url) : null, reason: a.grade_reason ?? null, dead_ends: deaths,
    };
  });
  return {
    race: race.id, site: race.site_slug, task_id: race.task_id, started_at: race.started_at, finished_at: race.finished_at,
    models: ants.map((a) => a.model),
    totals: {
      steps: steps.length,
      in_tokens: ants.reduce((s, a) => s + (a.in_tokens || 0), 0),
      out_tokens: ants.reduce((s, a) => s + (a.out_tokens || 0), 0),
      est_usd: +ants.reduce((s, a) => s + usd(a), 0).toFixed(6),
    },
    survivors: lines.filter((l) => l.solved).map((l) => l.ant),
    lines,
  };
}

/** Cost per success for one model over runs: total est. USD / solved runs (null when it never solved). */
export function costPerSuccess(runs) {
  const solved = runs.filter((r) => r.solved).length;
  const spent = runs.reduce((s, r) => s + r.est_usd, 0);
  return { runs: runs.length, solved, est_usd: +spent.toFixed(6), per_success: solved ? +(spent / solved).toFixed(6) : null };
}

/** Across races (e.g. baseline + its fix re-race): the cheapest solved run, by estimated cost. */
export function cheapestGoodEnough(summaries) {
  const solved = summaries.flatMap((s) => s.lines.filter((l) => l.solved).map((l) => ({ ...l, race: s.race, site: s.site })));
  if (!solved.length) return null;
  solved.sort((a, b) => a.est_usd - b.est_usd || a.hops - b.hops);
  return solved[0];
}

/** Dead ends an ant met, keyed by what a docs team would fix; ranked by ant deaths, then by hits. */
export function rankFixes(summaries, { pages = [], gold = null } = {}) {
  const goldSet = gold ? new Set(gold.map(canonPath)) : null;
  const misled = (l) => (goldSet ? !goldSet.has(l.cited) : /not a gold page/.test(l.reason || ''));
  const orphan = new Set(pages.filter((p) => p.orphan).map((p) => canonPath(p.path)));
  const fixes = new Map();
  const hit = (key, make, ant, solved) => {
    const f = fixes.get(key) ?? fixes.set(key, { key, ...make(), ants: new Set(), deaths: new Set(), hits: 0 }).get(key);
    f.hits++; f.ants.add(ant); if (!solved) f.deaths.add(ant);
  };
  for (const s of summaries) {
    for (const l of s.lines) {
      const who = `${s.race}:${l.ant}`;
      for (const d of l.dead_ends) {
        if (d.kind === 'empty_js') hit(`js:${d.path}`, () => ({ kind: d.kind, path: d.path, fix: `Server-render ${d.path} or publish a Markdown twin`, why: '0 words without JavaScript' }), who, l.solved);
        else if (d.kind === 'dead_link') hit(`${d.status ?? 404}:${d.path}`, () => ({ kind: d.kind, path: d.path, fix: `Fix or remove the links to ${d.path}`, why: `the page returns ${d.status ?? 404}` }), who, l.solved);
        else if (d.kind === 'not_found' && /\/llms\.txt$/.test(d.path)) hit('llms', () => ({ kind: 'llms_txt', path: d.path, fix: 'Publish /llms.txt (an index for agents)', why: 'an ant asked for it and got 404' }), who, l.solved);
        else if (d.kind === 'not_found') hit(`guess:${d.path}`, () => ({ kind: d.kind, path: d.path, fix: `Redirect ${d.path} to the right page`, why: 'an ant guessed this URL' }), who, l.solved);
        else if (d.kind === 'loop') hit(`loop:${d.path}`, () => ({ kind: d.kind, path: d.path, fix: `Break the navigation loop at ${d.path}`, why: 'an ant went round in circles' }), who, l.solved);
        else if (d.kind === 'no_hits') hit('nohits', () => ({ kind: d.kind, path: '', fix: 'Use the words agents search with in titles and headings', why: 'a search found nothing' }), who, l.solved);
      }
      // A wrong answer that carries outdated values and cites a page that is not a gold page: that page misled the ant.
      const stale = l.facts ? l.facts.stale.length > 0 : /outdated/.test(l.reason || '');
      if (!l.solved && l.outcome === 'wrong' && stale && l.cited && misled(l)) {
        const isOrphan = orphan.has(l.cited);
        hit(`stale:${l.cited}`, () => ({ kind: 'stale', path: l.cited, fix: `Mark ${l.cited} as outdated or redirect it to the current page`, why: `ants copied its old values${isOrphan ? ' (no page links to it; search finds it)' : ''}` }), who, false);
      }
    }
  }
  return [...fixes.values()]
    .map((f) => ({ kind: f.kind, path: f.path, fix: f.fix, why: f.why, deaths: f.deaths.size, ants: f.ants.size, hits: f.hits }))
    .sort((a, b) => b.deaths - a.deaths || b.hits - a.hits || a.path.localeCompare(b.path))
    .slice(0, 5);
}

/** Full report for a race and the races it is compared with (its baseline or its fix re-race). */
export function buildReport(main, others = [], { pages = [], prices = null, gold = null, task = null } = {}) {
  const all = [main, ...others].map((r) => raceSummary(r, task));
  const byModel = new Map();
  for (const s of all) for (const l of s.lines) (byModel.get(l.model) ?? byModel.set(l.model, []).get(l.model)).push(l);
  return {
    races: all,
    cost_per_success: [...byModel.entries()].map(([model, runs]) => ({ model, ...costPerSuccess(runs) })),
    cheapest_good_enough: cheapestGoodEnough(all),
    fixes: rankFixes(all, { pages, gold }),
    price_source: prices ? { source: prices.source, fetched: prices.fetched } : null,
  };
}
