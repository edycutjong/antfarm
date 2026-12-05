// Ant Farm page: first paint is a recorded race already replaying (no form, no wait). Replay data comes from
// Netlify Database through the Server (/api/replay/:id); if the Server is still waking, a snapshot exported from the
// same rows paints first and the label says so until the database answers.
import { initLive } from './live.js';
import { layoutGraph, keyOf } from './layout.js';
import { Timeline, DEAD, deadWhy, TIERS, pathKey } from './timeline.js';
import { Stage, COLORS } from './stage.js';
import { watchRace } from './stream.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'style') n.style.cssText = v; else n.setAttribute(k, v); }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
};
const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
const fmtUsd = (x) => { x = Number(x) || 0; return '$' + (x === 0 ? '0' : x < 0.001 ? x.toFixed(5) : x < 0.1 ? x.toFixed(4) : x.toFixed(3)); };
const fmtWhen = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC';
const PROVIDER = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google' };
const baseSlug = (s) => String(s || '').split('+')[0];
function siteName(slug) {
  const base = baseSlug(slug), name = base === 'acme' ? 'Acme Cloud docs' : base;
  return slug.endsWith('+llms') ? `${name} + llms.txt & Markdown twins` : name;
}

const S = {
  featured: null, replay: null, src: null, tl: null, pos: null, vt: 0, playing: true, speed: 2, live: null,
  cache: new Map(), applied: -1, logCount: 0, ended: false,
};
const AF = (window.__antfarm = window.__antfarm || {});
const stage = new Stage($('stage'), $('tip'));

// ---------- loading ----------
async function fetchJson(url, opts) { const r = await fetch(url, opts); if (!r.ok) throw new Error(`${url} → ${r.status}`); return r.json(); }

async function loadReplay(id) {
  if (S.cache.has(id)) return S.cache.get(id);
  const t0 = performance.now();
  const api = fetchJson(`/api/replay/${encodeURIComponent(id)}`).then((d) => ({ d, src: 'db', ms: Math.round(performance.now() - t0) }));
  const snapUrl = S.featured?.snapshots?.[id];
  const snap = snapUrl ? fetchJson(snapUrl).then((d) => ({ d, src: 'snapshot' })).catch(() => null) : Promise.resolve(null);
  // Cold-start feedback while the Server wakes (budget: 20 s to first byte).
  const status = $('stage-status');
  const tick = setInterval(() => { status.textContent = `Waking Netlify Server… ${((performance.now() - t0) / 1000).toFixed(0)} s`; }, 500);
  try {
    const first = await Promise.race([api.catch(() => null), sleep(1500).then(() => null)]);
    if (first) { S.cache.set(id, first); return first; }
    const s = await snap;
    if (s) {
      api.then((r) => { S.cache.set(id, r); if (S.replay?.race.id === id) { S.src = 'db'; AF.source = 'db'; renderMeta(); } }).catch(() => {});
      return s;
    }
    const r = await api; S.cache.set(id, r); return r;
  } finally { clearInterval(tick); status.textContent = ''; }
}

// ---------- show a replay ----------
function show({ d, src }, { keepLayout = false, autoplay = true } = {}) {
  S.replay = d; S.src = src;
  const sameSite = keepLayout && S.pos && baseSlug(S.shownSlug) === baseSlug(d.race.site_slug);
  const prev = sameSite ? new Map([...S.nodesByKey].map(([k, n]) => [k, S.pos.get(n.id)])) : null;
  if (prev) prev.slots = S.pos.slots;
  const rootPath = new URL(d.race.root_url).pathname;
  S.pos = layoutGraph(d.graph, { rootPath, prev });
  S.nodesByKey = new Map(d.graph.nodes.map((n) => [keyOf(n.path), n]));
  S.shownSlug = d.race.site_slug;
  S.rootPath = rootPath;
  S.tl = Timeline.fromReplay(d, d.graph.nodes);
  S.outcomes = Object.fromEntries((d.report?.races?.[0]?.lines ?? []).filter((l) => l.outcome).map((l) => [l.ant, l]));
  S.ants = d.ants.map((a) => a.ant).sort((a, b) => TIERS.indexOf(a) - TIERS.indexOf(b));
  stage.setScene({ graph: d.graph, pos: S.pos, timeline: S.tl, rootPath, outcomes: S.outcomes, stalePaths: (d.report?.fixes ?? []).filter((f) => f.kind === 'stale').map((f) => keyOf(f.path)) });
  S.vt = 0; S.applied = -1; S.logCount = 0; S.ended = false; S.playing = autoplay;
  $('log').textContent = '';
  renderHead(); renderMeta(); renderCards(); renderReport(); renderFix();
  Object.assign(AF, { race: d.race.id, site: d.race.site_slug, source: src, events: S.tl.events.length, duration: +S.tl.duration.toFixed(2), nodes: d.graph.nodes.length });
  const u = new URL(location.href);
  if (u.searchParams.get('race') !== d.race.id && !S.live) { u.searchParams.set('race', d.race.id); history.replaceState(null, '', u); }
}

function renderHead() {
  const d = S.replay;
  const eyebrow = $('mode');
  eyebrow.className = 'eyebrow' + (S.live ? ' live' : '');
  eyebrow.textContent = S.live ? 'Live race: streaming every step' : d.pair?.role === 'before' ? 'Replay of the re-race on a fixed copy' : 'Replay of a recorded race';
  const pages = d.graph.nodes.filter((n) => n.kind === 'page').length;
  $('race-title').textContent = `${siteName(d.race.site_slug)} · ${pages} pages${baseSlug(d.race.site_slug) === 'acme' ? ' (a test site)' : ''}`;
  $('task').replaceChildren(el('b', {}, 'Task: '), d.race.task);
  const v = $('variant');
  v.hidden = !d.pair;
  const role = d.pair?.role === 'before' ? 'after' : 'before';
  for (const b of v.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.role === role));
}

function crawlLine(r, graph) {
  const when = r.site_crawled_at ? new Date(r.site_crawled_at).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) : null;
  const nodes = graph?.nodes ?? [];
  if (/^fix copy/.test(r.site_note || '')) {
    const twins = nodes.filter((n) => n.kind === 'twin').length, pages = nodes.filter((n) => n.kind === 'page').length;
    return `generated ${when ?? ''} from the crawled pages: ${fmtInt(pages)} pages + ${fmtInt(twins)} Markdown twins + llms.txt (not crawled)`.replace('generated  from', 'generated from');
  }
  const pages = nodes.length ? nodes.filter((n) => n.kind === 'page').length : Math.max(0, (r.site_pages || 0));
  const dead = nodes.filter((n) => n.kind === 'missing').length;
  const note = String(r.site_note || '').replace(/^crawled \d{4}-[\d\-T:.Z]+;?\s*/, '');
  return [`${fmtInt(pages)} pages${dead ? ` (+${dead} dead link${dead > 1 ? 's' : ''})` : ''}`, when && `crawled ${when}`,
    note || (r.site_robots === true ? 'robots.txt found' : r.site_robots === false ? 'no robots.txt found' : null)].filter(Boolean).join(' · ');
}

function renderMeta() {
  const d = S.replay;
  const tot = d.report?.races?.[0]?.totals ?? { steps: d.steps.length, in_tokens: 0, out_tokens: 0, est_usd: 0 };
  const cpu = d.prices?.credits_per_usd ?? 180;
  const item = (k, v, cls = '') => el('div', { class: cls }, el('dt', {}, k), el('dd', {}, v));
  $('meta').replaceChildren(
    item(d.pair?.role === 'before' ? 'Re-race recorded' : 'Recorded', fmtWhen(d.race.started_at)),
    item('Models', d.ants.map((a) => a.model).join(' · ')),
    item('Steps', fmtInt(tot.steps)),
    item('Tokens', `${fmtInt(tot.in_tokens)} in · ${fmtInt(tot.out_tokens)} out`),
    item('Cost', `${fmtUsd(tot.est_usd)} est. (≈${(tot.est_usd * cpu).toFixed(1)} credits)`),
    ...(d.race.site_pages ? [item('Crawl', crawlLine(d.race, d.graph), 'crawl')] : []),
    item('Data', S.src === 'db' ? 'Netlify Database' : 'snapshot of the database rows (Server waking)', 'src' + (S.src === 'db' ? '' : ' snap')),
  );
}

// ---------- ant cards ----------
function priceLine(model) {
  const p = S.replay.prices?.models?.[model];
  return p ? `$${p.usd_per_mtok_in} in / $${p.usd_per_mtok_out} out per M tokens` : 'price not listed';
}
function renderCards() {
  const d = S.replay;
  $('ants').replaceChildren(...S.ants.map((ant) => {
    const a = d.ants.find((x) => x.ant === ant);
    return el('article', { class: 'ant', id: `ant-${ant}`, style: `--c:${COLORS[ant]}` },
      el('header', {}, el('span', { class: 'tier' }, ant), el('span', { class: 'model' }, a.model), el('span', { class: 'prov' }, `${PROVIDER[a.provider] ?? a.provider} · ${priceLine(a.model)}`)),
      el('p', { class: 'now' }, 'At the docs home page.'),
      el('dl', {}, el('dt', {}, 'hops'), el('dt', {}, 'tokens'), el('dt', {}, 'est. cost'),
        el('dd', { 'data-k': 'hops' }, '0'), el('dd', { 'data-k': 'tok' }, '0'), el('dd', { 'data-k': 'usd' }, '$0')),
      el('p', { class: 'out', 'aria-live': 'polite' }));
  }));
}

const short = (p) => { const k = keyOf(p), r = keyOf(S.rootPath); return k === r ? '/ (home)' : k.startsWith(r + '/') ? k.slice(r.length) : k; };
function describe(e) {
  const s = e.step;
  if (e.tool === 'search') return [`search “${s.arg}” → `, e.hits.length ? `${e.hits.length} hits: ${String(s.note).split(/\s+/).filter(Boolean).map(short).join(', ')}` : el('span', { class: 'bad' }, 'no hits')];
  if (e.tool === 'open' || e.tool === 'follow') {
    const where = s.path ? short(s.path) : short(pathKey(s.arg));
    return [`${e.tool} ${where}`, DEAD[e.kind] ? el('span', { class: 'bad' }, ` → ${deadWhy(e)}`) : ''];
  }
  if (e.tool === 'answer') return [el('span', { class: 'ans' }, `answer, citing ${s.arg ? short(pathKey(s.arg)) : '(nothing)'}: `), `“${String(s.note).slice(0, 160)}${String(s.note).length > 160 ? '…' : ''}”`];
  return [`${e.tool}: `, el('span', { class: 'bad' }, s.note || e.kind)];
}

function applyUpTo(vt) {
  const evs = S.tl.events;
  let idx = 0; while (idx < evs.length && evs[idx].t <= vt) idx++;
  if (idx === S.applied && !S.forceCards) return;
  S.forceCards = false;
  const d = S.replay;
  for (const ant of S.ants) {
    const mine = evs.slice(0, idx).filter((e) => e.ant === ant);
    const card = $(`ant-${ant}`); if (!card) continue;
    const a = d.ants.find((x) => x.ant === ant);
    const p = d.prices?.models?.[a.model];
    const tin = mine.reduce((s, e) => s + (e.step.in_tokens || 0), 0), tout = mine.reduce((s, e) => s + (e.step.out_tokens || 0), 0);
    const answered = mine.some((e) => e.tool === 'answer') || (S.ended && a.outcome);
    const out = S.outcomes[ant];
    const usd = answered && out ? out.est_usd : p ? (tin * p.usd_per_mtok_in + tout * p.usd_per_mtok_out) / 1e6 : 0;
    card.querySelector('[data-k=hops]').textContent = `${mine.length} / 15`;
    card.querySelector('[data-k=tok]').textContent = `${fmtInt(tin)} in · ${fmtInt(tout)} out`;
    card.querySelector('[data-k=usd]').textContent = fmtUsd(usd);
    const last = mine[mine.length - 1];
    card.querySelector('.now').replaceChildren(...(last ? describe(last) : ['At the docs home page.']));
    const o = card.querySelector('.out');
    if (answered && out) {
      o.className = 'out ' + (out.solved ? 'ok' : 'no');
      const f = out.facts;
      o.replaceChildren(`${out.solved ? '✓ solved' : '✕ not solved'} in ${out.hops} hops`,
        f && !out.solved ? el('small', {}, `missing ${f.missing.join(', ')}`) : '');
    }
    else o.textContent = '';
  }
  // step log: incremental while playing forward, rebuilt when scrubbing back
  const log = $('log');
  if (idx < S.logCount) { log.textContent = ''; S.logCount = 0; }
  for (let i = S.logCount; i < idx; i++) {
    const e = evs[i];
    log.append(el('li', { class: S.applied >= 0 && idx - i <= 3 ? 'new' : '' },
      el('span', { class: 't' }, `${e.t.toFixed(1)} s`), el('span', { class: 'who', style: `color:${COLORS[e.ant]}` }, `${e.ant} #${e.n}`), el('span', { class: 'what' }, ...describe(e))));
  }
  if (idx > S.logCount && S.playing) log.scrollTop = log.scrollHeight;
  S.logCount = idx; S.applied = idx;
}

// ---------- report ----------
function recordLine(rep, cg) {
  const r = (rep.record ?? []).find((x) => x.site === cg.site && x.model === cg.model);
  if (!r) return '';
  const probe = r.probes ? ` (${r.probes === 1 ? 'one of them a one-ant test run' : `${r.probes} of them one-ant test runs`}, not shown as a replay)` : '';
  return ` ${cg.site.endsWith('+llms') ? 'With the fix' : 'On these docs'}, ${cg.model} solved ${r.solved} of ${r.runs} recorded run${r.runs === 1 ? '' : 's'}${probe}.`;
}
/** When the docs as they are had no solve, say so next to the winner of the fixed copy. */
function beforeLine(rep) {
  const base = rep.races.find((r) => !String(r.site).includes('+'));
  return base && !base.lines.some((l) => l.solved) ? ' On the docs as they are, none of the three solved it.' : '';
}
function renderReport() {
  const d = S.replay, rep = d.report;
  if (!rep) return;
  const cpu = d.prices?.credits_per_usd ?? 180;
  const cg = rep.cheapest_good_enough;
  const variantName = (slug) => (slug?.endsWith('+llms') ? 'with llms.txt + Markdown twins' : 'on the docs as they are');
  $('headline').replaceChildren(...(cg
    ? ['Cheapest model that’s good enough: ', el('b', {}, cg.model), ` (${variantName(cg.site)})`, el('small', {}, `Solved in ${cg.hops} hops for ${fmtUsd(cg.est_usd)} est.: the cheapest run that solved this one task. Computed from the race logs.${recordLine(rep, cg)}${beforeLine(rep)}`)]
    : ['Cheapest model that’s good enough: ', el('span', { class: 'none' }, 'none of the three'), el('small', {}, `No ant solved this task in the recorded ${rep.races.length > 1 ? 'races' : 'race'}. Computed from the race logs; it fills in only when an ant actually solves the task.`)]));

  // runs table: one race, or before → after when the pair exists
  const races = rep.races;
  const before = d.pair?.role === 'before' ? races[1] : races[0];
  const after = d.pair ? (d.pair.role === 'before' ? races[0] : races[1]) : null;
  const cell = (l) => (l ? [el('span', { class: l.solved ? 'ok' : 'no' }, l.solved ? '✓ solved' : '✕ ' + l.label), el('br'), `${l.hops} hops · ${fmtUsd(l.est_usd)}`,
    l.facts?.missing.length && !l.solved ? [el('br'), el('span', { class: 'small' }, `missing ${l.facts.missing.join(', ')}`)] : ''] : ['—']);
  // every dead end in order, then the misleading page if the answer copied outdated values from it
  const firstDeath = (l) => {
    if (!l) return '—';
    const parts = l.dead_ends.map((d) => `${short(d.path)}: ${d.label}`);
    const blamed = rep.fixes.some((f) => f.kind === 'stale' && keyOf(f.path) === keyOf(l.cited || ''));
    if (!l.solved && blamed) parts.push(`copied outdated values from ${short(l.cited)}`);
    if (!parts.length) return l.solved ? '—' : 'no dead end met';
    return parts.join(' → ');
  };
  const head = after
    ? el('tr', {}, el('th', {}, 'ant'), el('th', {}, 'docs as they are'), el('th', {}, 'with llms.txt + twins'), el('th', {}, 'where it got stuck (before)'))
    : el('tr', {}, el('th', {}, 'ant'), el('th', {}, 'result'), el('th', {}, 'tokens in / out'), el('th', {}, 'where it got stuck'));
  const rows = before.lines.slice().sort((a, b) => TIERS.indexOf(a.ant) - TIERS.indexOf(b.ant)).map((l) => {
    const sw = el('span', { class: 'sw', style: `background:${COLORS[l.ant]}` });
    const who = el('td', {}, sw, el('b', {}, l.model), el('br'), el('span', { class: 'small' }, l.ant));
    if (after) { const m = after.lines.find((x) => x.model === l.model); return el('tr', {}, who, el('td', { class: 'num', 'data-label': 'docs as they are' }, ...cell(l)), el('td', { class: 'num', 'data-label': 'with llms.txt + twins' }, ...cell(m)), el('td', { 'data-label': 'where it got stuck (before)' }, firstDeath(l))); }
    return el('tr', {}, who, el('td', { class: 'num', 'data-label': 'result' }, ...cell(l)), el('td', { class: 'num', 'data-label': 'tokens in / out' }, `${fmtInt(l.in_tokens)} / ${fmtInt(l.out_tokens)}`), el('td', { 'data-label': 'where it got stuck' }, firstDeath(l)));
  });
  $('runs-title').textContent = after ? 'Before and after the fix (same task, same three models)' : 'How each ant did';
  $('runs').replaceChildren(el('thead', {}, head), el('tbody', {}, ...rows));

  $('fixes').replaceChildren(...(rep.fixes.length ? rep.fixes.map((f) => el('li', {}, f.fix, el('small', {}, `${f.why} · ${f.ants} ant run${f.ants === 1 ? '' : 's'} met it, ${f.deaths === f.ants ? (f.ants === 1 ? 'and it' : 'all') : f.deaths} then failed the task`))) : [el('li', {}, 'No dead ends recorded.')]));
  // Cost per success over EVERY recorded run of this task on these docs (both versions), from the track record.
  const per = new Map();
  for (const r of rep.record ?? []) { const m = per.get(r.model) ?? per.set(r.model, { model: r.model, runs: 0, solved: 0, stopped: 0, est_usd: 0 }).get(r.model); m.runs += r.runs; m.solved += r.solved; m.stopped += r.stopped; m.est_usd += r.est_usd; }
  const order = S.ants.map((ant) => d.ants.find((x) => x.ant === ant)?.model);
  const cps = [...per.values()].sort((a, b) => order.indexOf(a.model) - order.indexOf(b.model));
  $('cps').replaceChildren(...cps.map((c) => el('li', {}, el('b', {}, c.model), ': ',
    c.solved ? `${fmtUsd(c.est_usd / c.solved)} per success (≈${((c.est_usd / c.solved) * cpu).toFixed(2)} credits)` : el('span', { class: 'no' }, 'no success yet'),
    el('span', { class: 'small' }, ` · ${c.solved} of ${c.runs} recorded run${c.runs === 1 ? '' : 's'} solved, with and without the fix${c.stopped ? `; ${c.stopped} stopped by a cost cap` : ''}`))));
  $('cps-note').textContent = `Every recorded run of this task on ${siteName(baseSlug(d.race.site_slug))}, before and after the fix, including one-ant test runs. Spend ÷ solves.`;
  const credUrl = String(d.prices?.credits_source ?? '').match(/https?:\/\/\S+/)?.[0];
  $('sources').replaceChildren(`Estimated cost = provider-reported tokens × list price (${d.prices?.source ?? 'data/prices.json'}, fetched ${d.prices?.fetched ?? '?'}). 1 USD of AI Gateway use = ${cpu} Netlify credits (`,
    credUrl ? el('a', { href: credUrl, rel: 'noopener' }, 'Netlify AI Gateway docs') : 'Netlify docs', '). Graded against the task\'s facts; the model\'s own claim never counts.');
}

// ---------- simulate fix ----------
function renderFix() {
  const d = S.replay, btn = $('fix'), note = $('fix-note');
  if (S.live) { btn.disabled = true; note.textContent = 'Watching a live race.'; return; }
  if (d.pair?.role === 'after') {
    btn.disabled = false; btn.textContent = 'Simulate fix: generate llms.txt + Markdown twins';
    note.textContent = 'Plays the recorded re-race: the same three models, the same task, on a copy of these docs with a generated llms.txt and a Markdown twin of every page. Nothing else changed.';
  } else if (d.pair?.role === 'before') {
    btn.disabled = false; btn.textContent = 'Back to the docs as they are';
    // what the ants actually used, counted from this race's steps
    const used = (re) => new Set(d.steps.filter((s) => (s.tool === 'open' || s.tool === 'follow' || s.tool === 'answer') && re.test(s.path || s.arg || '')).map((s) => s.ant)).size;
    const n = d.ants.length;
    note.textContent = `This copy adds /llms.txt and a Markdown twin of every page (green); the pages themselves are unchanged. In this race ${used(/\/llms\.txt$/)} of ${n} ants opened llms.txt and ${used(/\.md$/)} of ${n} read or cited a Markdown twin.`;
  } else {
    btn.disabled = true; btn.textContent = 'Simulate fix: generate llms.txt + Markdown twins';
    note.textContent = 'The re-race on the fixed copy has not been recorded yet for this race.';
  }
}
async function goPair(role) {
  const d = S.replay;
  if (!d.pair) return;
  const want = d.pair.role === role ? d.pair.id : null;
  if (!want) return;
  $('fix').disabled = true;
  const r = await loadReplay(want);
  show(r, { keepLayout: true });
}
$('fix').addEventListener('click', () => goPair(S.replay?.pair?.role === 'after' ? 'after' : 'before'));
for (const b of $('variant').querySelectorAll('button')) b.addEventListener('click', () => goPair(b.dataset.role));

// ---------- controls ----------
const setPlaying = (p) => { S.playing = p; $('play').textContent = p ? '❚❚' : '▶'; $('play').setAttribute('aria-label', p ? 'Pause' : 'Play'); };
$('play').addEventListener('click', () => { if (S.ended) { S.vt = 0; S.ended = false; } setPlaying(!S.playing); });
$('restart').addEventListener('click', () => { S.vt = 0; S.ended = false; setPlaying(true); });
for (const b of document.querySelectorAll('.speed button')) b.addEventListener('click', () => {
  S.speed = Number(b.dataset.speed);
  for (const x of document.querySelectorAll('.speed button')) x.setAttribute('aria-pressed', String(x === b));
});
$('scrub').addEventListener('input', (e) => { if (S.live) return; S.vt = (e.target.value / 1000) * (S.tl.duration + 1); S.ended = false; S.forceCards = true; });
// Keyboard: Space plays/pauses (also on the scrubber); Left/Right step to the previous/next recorded step.
document.addEventListener('keydown', (e) => {
  const t = document.activeElement, onRange = t?.id === 'scrub';
  if (e.code === 'Space' && (onRange || !/INPUT|BUTTON|TEXTAREA|SELECT/.test(t?.tagName))) { e.preventDefault(); $('play').click(); return; }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (t === document.body || t?.id === 'stage') && S.tl && !S.live) {
    e.preventDefault();
    const times = S.tl.events.map((x) => x.t);
    const nxt = e.key === 'ArrowRight' ? times.find((x) => x > S.vt + 0.01) ?? S.tl.duration + 1 : [...times].reverse().find((x) => x < S.vt - 0.01) ?? 0;
    S.vt = nxt; S.ended = false; S.forceCards = true; setPlaying(false);
  }
});
$('task').addEventListener('click', () => $('task').classList.toggle('open'));

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  if (S.tl) {
    if (S.live) S.vt = (performance.now() - S.live.t0) / 1000;
    else if (S.playing) {
      S.vt += dt * S.speed;
      if (S.vt >= S.tl.duration + 1) { S.vt = S.tl.duration + 1; S.ended = true; S.forceCards = true; setPlaying(false); }
    }
    applyUpTo(S.vt);
    stage.draw(S.vt, S.ants);
    const total = S.tl.duration;
    $('clock').textContent = S.live ? `${S.vt.toFixed(1)} s · live` : `${Math.min(S.vt, total).toFixed(1)} s / ${total.toFixed(1)} s · ${S.speed}× real time`;
    if (!S.live && document.activeElement !== $('scrub')) $('scrub').value = String(Math.round((S.vt / (total + 1)) * 1000));
    AF.vt = +S.vt.toFixed(2);
  }
  requestAnimationFrame(frame);
}

// ---------- live ----------
async function startLive(id) {
  const r = await loadReplay(id);
  S.live = { t0: performance.now() };
  show(r, { autoplay: true });
  const already = S.tl.duration;
  S.live.t0 = performance.now() - already * 1000;
  const status = $('stage-status');
  watchRace(id, {
    onStep: (s) => { S.tl.add(s, (performance.now() - S.live.t0) / 1000); },
    onAnt: (a) => { const ant = S.replay.ants.find((x) => x.ant === a.ant); if (ant) Object.assign(ant, a); },
    onStatus: (st) => { status.textContent = `Streaming: ${st.ws_steps} steps over Netlify Server WebSocket (${st.ws_state}) · ${st.poll_steps} via Netlify Database polling`; },
    onDone: async () => {
      status.textContent = 'Race finished. Loading the recording…';
      S.cache.delete(id);
      await sleep(800);
      const fin = await loadReplay(id);
      S.live = null; show(fin, { autoplay: false });
      S.vt = S.tl.duration + 1; S.ended = true; S.forceCards = true; setPlaying(false);
      status.textContent = '';
    },
  });
}

// ---------- boot ----------
initLive({ el, fmtUsd });
(async () => {
  requestAnimationFrame(frame);
  try { S.featured = await fetchJson('/data/featured.json'); } catch { S.featured = null; }
  const q = new URLSearchParams(location.search);
  if (q.get('live')) return startLive(q.get('live'));
  const id = q.get('race') || S.featured?.default;
  if (!id) { $('race-title').textContent = 'No recorded race yet'; return; }
  try { show(await loadReplay(id)); }
  catch (e) { $('race-title').textContent = 'Could not load the recorded race'; $('stage-status').textContent = String(e.message || e); }
})();
