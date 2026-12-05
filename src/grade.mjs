// Honest grading for seeded tasks: string facts in the ant's final answer. The model saying "done" never counts.
const norm = (s) => s.toLowerCase().replace(/[`*_"']/g, '').replace(/\s+/g, ' ');

export function grade(task, answer, citedUrl = '') {
  const a = norm(answer);
  const missing = task.gold_facts.filter((f) => !a.includes(norm(f)));
  const stale = (task.stale_facts ?? []).filter((f) => a.includes(norm(f)));
  if (!missing.length) return { solved: true, reason: `all ${task.gold_facts.length} facts present${stale.length ? `; also mentions outdated ${stale.join(', ')}` : ''}; cited ${citedUrl || '(none)'}` };
  return { solved: false, reason: `missing ${missing.join(', ')}${stale.length ? `; gave outdated ${stale.join(', ')}` : ''}; cited ${citedUrl || '(none)'}` };
}
