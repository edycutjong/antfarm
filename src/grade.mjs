// Honest grading for seeded tasks: string facts in the ant's final answer. The model saying "done" never counts.
// The facts come from the task's gold pages; whether the ant cited one of them is recorded alongside.
const norm = (s) => s.toLowerCase().replace(/[`*_"']/g, '').replace(/\s+/g, ' ');

/** '/acme/tls', 'https://x/acme/tls.html', '/acme/tls.md', '/acme/networking/' → comparable path. */
export function canonPath(u) {
  let p = String(u || '').trim();
  try { p = new URL(p, 'https://x.invalid').pathname; } catch { return ''; }
  return p.replace(/\/index\.(html?|md)$/, '/').replace(/\.(html?|md)$/, '').replace(/\/$/, '') || '/';
}

export function citesGold(task, citedUrl) {
  if (!task.gold_urls?.length || !citedUrl) return false;
  const c = canonPath(citedUrl);
  return task.gold_urls.some((g) => canonPath(g) === c);
}

/** Which gold facts an answer lacks and which outdated values it mentions (the basis of every grade). */
export function factCheck(task, answer) {
  const a = norm(answer || '');
  return { missing: task.gold_facts.filter((f) => !a.includes(norm(f))), stale: (task.stale_facts ?? []).filter((f) => a.includes(norm(f))) };
}

export function grade(task, answer, citedUrl = '') {
  const { missing, stale } = factCheck(task, answer);
  const gold = citesGold(task, citedUrl);
  const cite = `cited ${citedUrl || '(none)'}${task.gold_urls?.length ? (gold ? ' (a gold page)' : ' (not a gold page)') : ''}`;
  if (!missing.length) return { solved: true, cited_gold: gold, reason: `all ${task.gold_facts.length} facts present${stale.length ? `; also mentions outdated ${stale.join(', ')}` : ''}; ${cite}` };
  // "mentions": a string match cannot tell an answer that gives an old value from one that warns against it.
  return { solved: false, cited_gold: gold, reason: `missing ${missing.join(', ')}${stale.length ? `; mentions outdated ${stale.join(', ')}` : ''}; ${cite}` };
}
