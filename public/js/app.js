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
const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const n = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
/** The ant glyph (the <symbol id="ant"> in index.html), coloured by currentColor. */
const antGlyph = (cls = 'glyph') => { const s = svgEl('svg', { class: cls, viewBox: '0 0 32 32', 'aria-hidden': 'true' }); s.append(svgEl('use', { href: '#ant' })); return s; };
const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
const fmtUsd = (x) => { x = Number(x) || 0; return '$' + (x === 0 ? '0' : x < 0.001 ? x.toFixed(6) : x < 0.1 ? x.toFixed(4) : x.toFixed(3)); };
const median = (xs) => { const v = xs.filter((x) => x > 0).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : 0; };
const fmtSec = (ms) => (ms >= 10000 ? (ms / 1000).toFixed(0) : (ms / 1000).toFixed(1)) + ' s';
const fmtWhen = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC';
const PROVIDER = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google' };
const baseSlug = (s) => String(s || '').split('+')[0];
function siteName(slug) {
  const base = baseSlug(slug), name = base === 'acme' ? 'Acme Cloud docs' : base;
  return slug.endsWith('+llms') ? `${name} + Markdown twins + llms.txt` : name;
}

const S = {
  featured: null, replay: null, src: null, tl: null, pos: null, vt: 0, playing: true, speed: 2, live: null,
  cache: new Map(), applied: -1, logCount: 0, ended: false,
};
const AF = (window.__antfarm = window.__antfarm || {});
const stage = new Stage($('stage'), $('tip'));

// ---------- loading ----------
async function fetchJson(url, opts) { const r = await fetch(url, opts); if (!r.ok) throw new Error(`${url} → ${r.status}`); return r.json(); }

async function loadReplay(id, { quiet = false } = {}) {
  if (S.cache.has(id)) return S.cache.get(id);
  const t0 = performance.now();
  const api = fetchJson(`/api/replay/${encodeURIComponent(id)}`).then((d) => ({ d, src: 'db', ms: Math.round(performance.now() - t0) }));
  const snapUrl = S.featured?.snapshots?.[id];
  const snap = snapUrl ? fetchJson(snapUrl).then((d) => ({ d, src: 'snapshot' })).catch(() => null) : Promise.resolve(null);
  // Cold-start feedback while the Server wakes (budget: 20 s to first byte).
  const status = $('stage-status');
  const tick = quiet ? null : setInterval(() => { status.textContent = `Waking Netlify Server… ${((performance.now() - t0) / 1000).toFixed(0)} s`; }, 500);
  try {
    const first = await Promise.race([api.catch(() => null), sleep(1500).then(() => null)]);
    if (first) { S.cache.set(id, first); return first; }
    const s = await snap;
    if (s) {
      api.then((r) => { S.cache.set(id, r); if (S.replay?.race.id === id) { S.src = 'db'; AF.source = 'db'; renderMeta(); } }).catch(() => {});
      return s;
    }
    const r = await api; S.cache.set(id, r); return r;
  } finally { if (tick) { clearInterval(tick); status.textContent = ''; } }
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
  hideVerdict();
  renderHead(); renderMeta(); renderCards(); renderReport(); renderFix(); renderTicks(); renderFixFile();
  if (d.pair && !S.live) loadReplay(d.pair.id, { quiet: true }).catch(() => {});
  Object.assign(AF, { race: d.race.id, site: d.race.site_slug, source: src, events: S.tl.events.length, duration: +S.tl.duration.toFixed(2), nodes: d.graph.nodes.length });
  const u = new URL(location.href);
  if (u.searchParams.get('race') !== d.race.id && !S.live) { u.searchParams.set('race', d.race.id); history.replaceState(null, '', u); }
}

function renderHead() {
  const d = S.replay;
  const eyebrow = $('mode');
  eyebrow.className = 'eyebrow' + (S.live ? ' live' : '');
  const when = new Date(d.race.started_at).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  eyebrow.textContent = S.live ? 'Live race: streaming every step' : `${d.pair?.role === 'before' ? 'Re-race on a fixed copy' : 'Recorded race'} · ${when} · real model calls through Netlify AI Gateway`;
  const pages = d.graph.nodes.filter((n) => n.kind === 'page').length;
  const acme = baseSlug(d.race.site_slug) === 'acme';
  const { cur } = pairRaces();
  const done = cur?.lines?.length && cur.lines.every((l) => l.outcome);
  const k = done ? cur.lines.filter((l) => l.solved).length : 0, n = cur?.lines?.length ?? 0;
  const hl = el('em', { class: 'hl ' + (k === n ? 'ok' : k ? 'mid' : 'no') }, `${k} of ${n}`);
  $('race-title').replaceChildren(...(S.live || !done ? [`${siteName(d.race.site_slug)} · ${pages} pages${acme ? ' (a test site)' : ''}`]
    : d.pair?.role === 'before' ? ['With Markdown twins + llms.txt: ', hl, ' solved it'] : [hl, ' AI agents solved this docs task']));
  const provs = [...new Set(d.ants.map((a) => PROVIDER[a.provider] ?? a.provider))];
  const chip = (cls, ...kids) => el('span', { class: 'chip ' + cls }, ...kids);
  $('site').replaceChildren(...(S.live ? [] : [
    el('span', { class: 'gwb' }, el('i'), 'Through Netlify AI Gateway'),
    chip('', el('b', {}, fmtInt(d.steps.length)), ` model calls to ${provs.join(', ').replace(/, ([^,]*)$/, ' and $1')}`),
    chip('opt-hide', 'median ', el('b', {}, fmtSec(median(d.steps.map((x) => x.ms)))), ' each'),
    chip('key', el('b', {}, '0'), ' provider keys in our code'),
  ]));
  $('task').replaceChildren(el('b', {}, 'Task: '), d.race.task);
  const v = $('variant');
  v.hidden = !d.pair; v.removeAttribute('data-pending');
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
    note || (r.site_robots === true ? 'robots.txt found' : r.site_robots === false ? 'no robots.txt (so every path is allowed)' : null)].filter(Boolean).join(' · ');
}

function renderMeta() {
  const d = S.replay;
  const tot = d.report?.races?.[0]?.totals ?? { steps: d.steps.length, in_tokens: 0, out_tokens: 0, est_usd: 0 };
  const cpu = d.prices?.credits_per_usd ?? 180;
  const item = (k, v, cls = '') => el('div', { class: cls }, el('dt', {}, k), el('dd', {}, v));
  $('meta').replaceChildren(
    item(d.pair?.role === 'before' ? 'Re-race recorded' : 'Recorded', fmtWhen(d.race.started_at)),
    item('Site', [`${siteName(d.race.site_slug)} · ${d.graph.nodes.filter((n) => n.kind === 'page').length} pages`, ...(baseSlug(d.race.site_slug) === 'acme' ? [' · ', el('span', { class: 'testsite' }, 'a test site, failures built in on purpose')] : [])]),
    item('Tokens', `${fmtInt(tot.in_tokens)} in · ${fmtInt(tot.out_tokens)} out`),
    item('Cost', `${fmtUsd(tot.est_usd)} est. (≈${(tot.est_usd * cpu).toFixed(1)} credits)`),
    item('Data', S.src === 'db' ? 'Netlify Database' : 'snapshot of the database rows (Server waking)', 'src' + (S.src === 'db' ? '' : ' snap')),
    ...(d.race.site_pages ? [el('div', { class: 'crawl' }, el('dt', {}, 'About'), el('dd', {}, el('details', {}, el('summary', {}, 'the crawl and the test site'),
      el('p', {}, el('b', {}, 'Crawl: '), crawlLine(d.race, d.graph)),
      baseSlug(d.race.site_slug) === 'acme' ? el('p', {}, 'Acme Cloud is a test site written for this app, with four common docs failures built in on purpose: the canonical page renders only with JavaScript, an old guide with no links to it gives outdated values, two help pages send you to each other, and a renamed page leaves a dead link. Its pages are public at ', el('a', { href: '/acme/' }, '/acme/'), '.') : '')))] : []),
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
      el('header', {}, antGlyph(), el('span', { class: 'tier' }, ant), el('span', { class: 'model' }, a.model), el('span', { class: 'prov', title: `${PROVIDER[a.provider] ?? a.provider} through Netlify AI Gateway · ${priceLine(a.model)}` }, el('span', { class: 'pv' }, PROVIDER[a.provider] ?? a.provider), el('span', { class: 'pr' }, ` · ${priceLine(a.model)}`))),
      el('p', { class: 'now' }, 'At the docs home page.'),
      el('dl', {}, el('dt', {}, 'hops'), el('dt', {}, 'tokens'), el('dt', {}, 'est. cost'), el('dt', { title: 'Median round trip of this ant\'s calls through Netlify AI Gateway, measured on the Server' }, 'per call'),
        el('dd', { 'data-k': 'hops' }, '0'), el('dd', { 'data-k': 'tok' }, '0'), el('dd', { 'data-k': 'usd' }, '$0'), el('dd', { 'data-k': 'ms' }, '–')),
      el('p', { class: 'out', 'aria-live': 'polite' }));
  }));
}

const short = (p) => { const k = keyOf(p), r = keyOf(S.rootPath); return k === r ? '/ (home)' : k.startsWith(r + '/') ? k.slice(r.length) : k; };
/** A page name that opens the page: only real pages (never a Markdown twin, llms.txt or a 404). Acme Cloud is served by this
 *  site under /acme/ (the stored root URL names the draft it was crawled from), other docs sites at their own address. */
function pageLink(path, text) {
  const n = path ? S.nodesByKey?.get(keyOf(path)) : null;
  if (!n || n.kind !== 'page') return text;
  const acme = baseSlug(S.replay.race.site_slug) === 'acme';
  let href;
  try { href = acme ? new URL(n.path, location.origin).href : new URL(n.path, S.replay.race.root_url).href; } catch { return text; }
  return el('a', { href, target: '_blank', rel: 'noopener' }, text);
}
function describe(e) {
  const s = e.step;
  if (e.tool === 'search') return [`search “${s.arg}” → `, e.hits.length ? `${e.hits.length} hits: ${String(s.note).split(/\s+/).filter(Boolean).map(short).join(', ')}` : el('span', { class: 'bad' }, 'no hits')];
  if (e.tool === 'open' || e.tool === 'follow') {
    const p = s.path || pathKey(s.arg), where = short(p);
    return [`${e.tool} `, pageLink(p, where), DEAD[e.kind] ? el('span', { class: 'bad' }, ` → ${deadWhy(e)}`) : ''];
  }
  if (e.tool === 'answer') return [el('span', { class: 'ans' }, 'answer, citing ', s.arg ? pageLink(pathKey(s.arg), short(pathKey(s.arg))) : '(nothing)', ': '), `“${String(s.note).slice(0, 160)}${String(s.note).length > 160 ? '…' : ''}”`];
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
    const vt = S.vt;
    const ms = median(mine.map((e) => e.step.ms));
    card.querySelector('[data-k=ms]').textContent = ms ? fmtSec(ms) : '–';
    const last = mine[mine.length - 1];
    card.querySelector('.now').replaceChildren(...(last ? describe(last) : ['At the docs home page.']));
    const stuck = last && DEAD[last.kind] && vt - last.t < 1.6;
    card.classList.toggle('is-ok', !!(answered && out?.solved));
    card.classList.toggle('is-dead', !!(answered && out && !out.solved));
    card.classList.toggle('is-stuck', !!(!answered && stuck));
    const o = card.querySelector('.out');
    if (answered && out) {
      o.className = 'out ' + (out.solved ? 'ok' : 'no');
      const f = out.facts;
      o.replaceChildren(`${out.solved ? '✓ solved' : '✕ not solved'} in ${out.hops} hops`,
        f && !out.solved ? (() => { const t = `missing ${f.missing.join(', ')}${f.stale?.length ? ` · mentions outdated ${f.stale.join(', ')}` : ''}`; return el('small', { title: t }, `missing ${f.missing.length} of ${f.total ?? f.missing.length} facts${f.stale?.length ? ' · mentions outdated values' : ''}`); })() : '');
    }
    else o.textContent = '';
  }
  // step log: incremental while playing forward, rebuilt when scrubbing back
  const log = $('log');
  if (idx < S.logCount) { log.textContent = ''; S.logCount = 0; }
  for (let i = S.logCount; i < idx; i++) {
    const e = evs[i];
    log.append(el('li', { class: S.applied >= 0 && idx - i <= 3 ? 'new' : '' },
      el('span', { class: 't' }, `${e.t.toFixed(1)} s`), el('span', { class: 'who', style: `color:${COLORS[e.ant]}` }, `${e.ant} #${e.n}`), el('span', { class: 'what' }, ...describe(e)),
      el('span', { class: 'gw', title: 'Round trip through Netlify AI Gateway (measured on the Server) · tokens in / out as the provider reported them' },
        e.step.ms ? `${fmtSec(e.step.ms)} · ${fmtInt(e.step.in_tokens)}/${fmtInt(e.step.out_tokens)}` : '–')));
  }
  if (idx > S.logCount && S.playing) log.scrollTop = log.scrollHeight;
  S.logCount = idx; S.applied = idx;
}

/** The race on screen (cur) and, when a re-race exists, the before/after pair: all from the report rows. */
function pairRaces() {
  const races = S.replay?.report?.races ?? [];
  const isAfter = S.replay?.pair?.role === 'before';
  return { cur: races[0], before: S.replay?.pair ? (isAfter ? races[1] : races[0]) : races[0], after: S.replay?.pair ? (isAfter ? races[0] : races[1]) : null, isAfter };
}
const solvedOf = (r) => (r?.lines ?? []).filter((l) => l.solved).length;
const totTok = (r) => (r?.totals?.in_tokens ?? 0) + (r?.totals?.out_tokens ?? 0);
const pct = (a, b) => (a ? Math.round(((b - a) / a) * 100) : 0);

// ---------- end-of-replay verdict (the before → after beat) ----------
function hideVerdict() { $('verdict').hidden = true; }
function showVerdict() {
  if (S.live) return;
  const { cur, before, after, isAfter } = pairRaces();
  if (!cur?.lines?.length) return;
  const k = solvedOf(cur), n = cur.lines.length;
  const v = $('verdict');
  const big = el('p', { class: 'v-big ' + (k === n ? 'ok' : k ? 'mid' : 'no') }, `${k} of ${n} solved it`);
  const row = el('ul', { class: 'v-ants', 'aria-label': 'Each ant' }, ...cur.lines.slice().sort((a, b) => TIERS.indexOf(a.ant) - TIERS.indexOf(b.ant))
    .map((l) => el('li', { class: l.solved ? 'ok' : 'no', style: `color:${COLORS[l.ant]}` }, antGlyph(''), el('b', {}, l.solved ? '✓' : '✕'), l.ant)));
  const close = el('button', { type: 'button', class: 'v-close', 'aria-label': 'Close' }, '×'); close.addEventListener('click', hideVerdict);
  const nw = (t) => el('span', { class: 'nw' }, t);
  const btn = (label, cls, fn) => { const b = el('button', { type: 'button', class: cls }, label); b.addEventListener('click', fn); return b; };
  if (after && !isAfter) {
    v.replaceChildren(close, row, big, el('p', { class: 'v-sub' }, nw(`${fmtInt(cur.totals.steps)} steps`), ' · ', nw(`${fmtInt(totTok(cur))} tokens`), ' · ', nw(`${fmtUsd(cur.totals.est_usd)} est.`), el('br'), nw('on the docs as they are')),
      btn('Replay it on the fixed docs →', 'primary', () => goPair('after')),
      el('p', { class: 'v-small' }, 'A recorded re-race: the same three models and task, on a copy with a Markdown twin of every page and an llms.txt.'));
  } else if (after && isAfter) {
    v.replaceChildren(close, row, big, el('p', { class: 'v-sub' }, nw(`Before the fix: ${solvedOf(before)} of ${before.lines.length}`), ' · ', nw(`steps ${fmtInt(before.totals.steps)} → ${fmtInt(cur.totals.steps)}`), ' · ', nw(`tokens ${String(pct(totTok(before), totTok(cur))).replace('-', '−')} %`), ' · ', nw(`cost ${fmtUsd(before.totals.est_usd)} → ${fmtUsd(cur.totals.est_usd)} est.`)),
      el('div', { class: 'v-row' }, btn('Read the AX report ↓', 'primary', () => $('report').scrollIntoView({ behavior: 'smooth' })), btn('Back to the docs as they are', '', () => goPair('before'))),
      el('p', { class: 'v-small' }, 'Computed from these two recorded races: one task, three models. A lead, not a benchmark.'));
  } else {
    v.replaceChildren(close, row, big, el('p', { class: 'v-sub' }, `${fmtInt(cur.totals.steps)} steps · ${fmtInt(totTok(cur))} tokens · ${fmtUsd(cur.totals.est_usd)} est.`),
      btn('Read the AX report ↓', 'primary', () => $('report').scrollIntoView({ behavior: 'smooth' })));
  }
  v.hidden = false;
}

// ---------- report ----------
function recordLine(rep, cg) {
  const rs = (rep.record ?? []).filter((x) => x.model === cg.model).sort((a, b) => (b.site === cg.site) - (a.site === cg.site));
  if (!rs.length) return '';
  const part = (r) => `${r.site.endsWith('+llms') ? 'with the fix' : 'on the docs as they are'} it solved ${r.solved} of ${r.runs} recorded run${r.runs === 1 ? '' : 's'}${r.probes ? ` (${r.probes === 1 ? 'one of them a one-ant test run' : `${r.probes} of them one-ant test runs`}, not shown as a replay)` : ''}`;
  const t = rs.map(part).join('; ');
  return t.charAt(0).toUpperCase() + t.slice(1) + '.';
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
  const variantName = (slug) => (slug?.endsWith('+llms') ? 'with Markdown twins + llms.txt' : 'on the docs as they are');
  const pr = pairRaces();
  const score = (r) => { const s = solvedOf(r), n = r?.lines?.length ?? 0; return el('span', { class: s === 0 ? 'r-no' : s === n ? 'r-ok' : 'r-mid' }, `${s} of ${n}`); };
  $('headline').replaceChildren(...(pr.after
    ? ['On the docs as they are, ', score(pr.before), ' models solved it. With Markdown twins + llms.txt, ', score(pr.after), ' did.',
       el('small', {}, `Steps ${fmtInt(pr.before.totals.steps)} → ${fmtInt(pr.after.totals.steps)} · tokens ${fmtInt(totTok(pr.before))} → ${fmtInt(totTok(pr.after))} · estimated cost ${fmtUsd(pr.before.totals.est_usd)} → ${fmtUsd(pr.after.totals.est_usd)}. Computed from the two recorded races of this task.`)]
    : [score(pr.cur), ' models solved it.']));
  renderDelta(pr);
  $('cheapest').replaceChildren(...(cg
    ? ['Cheapest model that solved it: ', el('b', {}, cg.model), ` (${variantName(cg.site)}${(() => { const r = (rep.record ?? []).find((x) => x.model === cg.model && x.site === cg.site); return r ? ` · solved ${r.solved} of ${r.runs} recorded run${r.runs === 1 ? '' : 's'}` : ''; })()})`, el('small', {}, `${cg.hops} hops for ${fmtUsd(cg.est_usd)} est., the cheapest solved run. ${recordLine(rep, cg)} One task and a handful of runs: a lead, not a verdict.`)]
    : ['Cheapest model that solved it: ', el('span', { class: 'none' }, 'none of the three'), el('small', {}, `No ant solved this task in the recorded ${rep.races.length > 1 ? 'races' : 'race'}. It fills in only when an ant actually solves the task.`)]));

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
    return parts.flatMap((t, i) => (i ? [el('br'), `→ ${t}`] : [t])); // one hop per line
  };
  const head = after
    ? el('tr', {}, el('th', {}, 'ant'), el('th', {}, 'docs as they are'), el('th', {}, 'with Markdown twins + llms.txt'), el('th', {}, 'where it got stuck (before)'))
    : el('tr', {}, el('th', {}, 'ant'), el('th', {}, 'result'), el('th', {}, 'tokens in / out'), el('th', {}, 'where it got stuck'));
  const rows = before.lines.slice().sort((a, b) => TIERS.indexOf(a.ant) - TIERS.indexOf(b.ant)).map((l) => {
    const sw = el('span', { class: 'sw', style: `background:${COLORS[l.ant]}` });
    const who = el('td', {}, sw, el('b', {}, l.model), el('br'), el('span', { class: 'small' }, l.ant));
    if (after) { const m = after.lines.find((x) => x.model === l.model); return el('tr', {}, who, el('td', { class: 'num', 'data-label': 'docs as they are' }, ...cell(l)), el('td', { class: 'num', 'data-label': 'with Markdown twins + llms.txt' }, ...cell(m)), el('td', { 'data-label': 'where it got stuck (before)' }, firstDeath(l))); }
    return el('tr', {}, who, el('td', { class: 'num', 'data-label': 'result' }, ...cell(l)), el('td', { class: 'num', 'data-label': 'tokens in / out' }, `${fmtInt(l.in_tokens)} / ${fmtInt(l.out_tokens)}`), el('td', { 'data-label': 'where it got stuck' }, firstDeath(l)));
  });
  $('runs-title').textContent = after ? 'Before and after the fix (same task, same three models)' : 'How each ant did';
  $('runs').replaceChildren(el('thead', {}, head), el('tbody', {}, ...rows));

  const hinted = (f) => /\/llms\.txt$/.test(keyOf(f.path || '')) ? ' (the ants\' instructions mention that many docs sites publish /llms.txt)' : '';
  $('fixes').replaceChildren(...(rep.fixes.length ? rep.fixes.map((f) => el('li', {}, f.fix, el('small', {}, `${f.why}${hinted(f)} · ${f.ants} ant run${f.ants === 1 ? '' : 's'} met it, ${f.deaths === f.ants ? (f.ants === 1 ? 'and it' : 'all') : f.deaths} then failed the task`))) : [el('li', {}, 'No dead ends recorded.')]));
  S.fixList = rep.fixes.map((f) => `- [ ] ${f.fix}\n      ${f.why}${hinted(f)}; ${f.ants} ant run${f.ants === 1 ? '' : 's'} met it, ${f.deaths} then failed the task`);
  // Cost per success over EVERY recorded run of this task on these docs (both versions), from the track record.
  const per = new Map();
  for (const r of rep.record ?? []) { const m = per.get(r.model) ?? per.set(r.model, { model: r.model, runs: 0, solved: 0, stopped: 0, est_usd: 0 }).get(r.model); m.runs += r.runs; m.solved += r.solved; m.stopped += r.stopped; m.est_usd += r.est_usd; }
  const order = S.ants.map((ant) => d.ants.find((x) => x.ant === ant)?.model);
  const cps = [...per.values()].sort((a, b) => order.indexOf(a.model) - order.indexOf(b.model));
  $('cps').replaceChildren(...cps.map((c) => el('li', {}, el('b', {}, c.model), ': ',
    c.solved ? `${fmtUsd(c.est_usd / c.solved)} per success (≈${((c.est_usd / c.solved) * cpu).toFixed(2)} credits)` : el('span', { class: 'no' }, 'no success yet'),
    el('span', { class: 'small' }, ` · solved ${c.solved} of ${c.runs} recorded run${c.runs === 1 ? '' : 's'} (${(rep.record ?? []).filter((r) => r.model === c.model).sort((a, b) => a.site.endsWith('+llms') - b.site.endsWith('+llms')).map((r) => `${r.site.endsWith('+llms') ? 'with the fix' : 'as they are'}: ${r.solved} of ${r.runs}`).join('; ')})${c.stopped ? `; ${c.stopped} stopped by a cost cap` : ''}`))));
  $('cps-note').textContent = `Every recorded run of this task on this ${d.graph.nodes.filter((n) => n.kind === 'page').length}-page version of ${siteName(baseSlug(d.race.site_slug))} and its fixed copy, including one-ant test runs. Spend ÷ solves.`;
  const credUrl = String(d.prices?.credits_source ?? '').match(/https?:\/\/\S+/)?.[0];
  $('sources').replaceChildren(`Estimated cost = provider-reported tokens × list price (${d.prices?.source ?? 'data/prices.json'}, fetched ${d.prices?.fetched ?? '?'}). 1 USD of AI Gateway use = ${cpu} Netlify credits (`,
    credUrl ? el('a', { href: credUrl, rel: 'noopener' }, 'Netlify AI Gateway docs') : 'Netlify docs', '). Graded against the task\'s facts; the model\'s own claim never counts. Grading looks for each fact as text in the final answer, so it cannot tell an answer that gives a fact from one that warns against it. Each ant reads what an agent without JavaScript gets: a page\'s first 350 words and its first 25 links. The ants\' instructions mention that many docs sites publish /llms.txt, as many agent prompts do, so asking for it is prompted, not discovered.');
}

// ---------- the race track: one lane per ant, a tick per recorded step (red = dead end, the answer marked by its grade) ----------
function renderTicks() {
  const svg = $('ticks'); svg.replaceChildren();
  if (!S.tl || S.live) return;
  const D = S.tl.duration + 1, H = 36;
  svg.setAttribute('viewBox', `0 0 1000 ${H}`);
  const lane = Object.fromEntries(S.ants.map((a, i) => [a, (H / (S.ants.length + 1)) * (i + 1)]));
  for (const a of S.ants) svg.append(svgEl('line', { x1: 0, x2: 1000, y1: lane[a], y2: lane[a], stroke: COLORS[a], 'stroke-opacity': '.16', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }));
  for (const e of S.tl.events) {
    const x = (e.t / D) * 1000, y = lane[e.ant];
    if (y == null) continue;
    const out = S.outcomes[e.ant];
    const ans = e.tool === 'answer', dead = !!DEAD[e.kind];
    const col = ans ? (out?.solved ? '#86e08a' : '#ff5a4f') : dead ? '#ff5a4f' : COLORS[e.ant];
    const r = ans ? 5.5 : dead ? 4.5 : 2.6;
    svg.append(svgEl('line', { x1: x, x2: x, y1: y - r, y2: y + r, stroke: col, 'stroke-width': ans ? 3.5 : dead ? 2.5 : 2, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }));
  }
}

// ---------- the fix as a file: the stored llms.txt of the Acme Cloud fix copy ----------
async function renderFixFile() {
  const box = $('fixfile'), d = S.replay;
  if (!d?.pair || baseSlug(d.race.site_slug) !== 'acme') { box.hidden = true; return; }
  if (S.llms === undefined) {
    S.llms = null;
    for (const url of ['/api/fix/acme/llms.txt', '/data/fix/acme-llms.txt']) {
      try { const r = await fetch(url); if (r.ok) { S.llms = { text: await r.text(), from: url }; break; } } catch { /* next */ }
    }
  }
  if (!S.llms) { box.hidden = true; return; }
  const lines = S.llms.text.split('\n');
  $('llms').replaceChildren(...lines.flatMap((l, i) => [l.startsWith('#') ? el('span', { class: 'h' }, l) : l.startsWith('>') ? el('span', { class: 'q' }, l) : l, i < lines.length - 1 ? '\n' : '']));
  const entries = lines.filter((l) => l.startsWith('- [')).length;
  $('llms-note').textContent = `The llms.txt stored in the fixed copy that the re-race ran on, generated by this app from the Acme Cloud test pages: ${entries} entries, one per page with text, each linking that page's Markdown twin (the page's extracted text, including text that otherwise needs JavaScript). ${S.llms.from.startsWith('/api') ? 'Served from Netlify Database.' : 'Served from a snapshot of the database row (Server waking).'} Shown exactly as stored, so its links name the draft deploy the copy was generated from; the Markdown twins exist only as stored rows of that copy, which the re-race read, so these links do not open.`;
  box.hidden = false;
}
$('copy-llms').addEventListener('click', async () => {
  const b = $('copy-llms'); if (!S.llms) return;
  let ok = false;
  try { await navigator.clipboard.writeText(S.llms.text); ok = true; } catch { /* below */ }
  b.textContent = ok ? 'Copied ✓' : 'Copy failed: select the text instead';
  setTimeout(() => { b.textContent = 'Copy llms.txt'; }, 2500);
});

/** Before → after as paired bars, from the two recorded races' totals (nothing typed). */
function renderDelta(pr) {
  const box = $('delta');
  if (!pr.after) { box.hidden = true; return; }
  const n = pr.before.lines.length;
  const rows = [
    ['Solved', solvedOf(pr.before), solvedOf(pr.after), (v) => `${v} of ${n}`, n],
    ['Steps', pr.before.totals.steps, pr.after.totals.steps, fmtInt],
    ['Tokens', totTok(pr.before), totTok(pr.after), fmtInt],
    ['Est. cost', pr.before.totals.est_usd, pr.after.totals.est_usd, fmtUsd],
  ];
  box.replaceChildren(el('p', { class: 'd-key' }, el('span', { class: 'b' }, 'Docs as they are'), el('span', { class: 'a' }, 'With Markdown twins + llms.txt')),
    ...rows.map(([k, b, a, f, max]) => {
      const m = max ?? Math.max(b, a, 1e-9), w = (v) => `${Math.max(v ? 3 : 0, (v / m) * 100).toFixed(1)}%`;
      const ch = k === 'Solved' ? (a > b ? `+${a - b}` : '') : `${String(pct(b, a)).replace('-', '−')} %`;
      return el('div', { class: 'd-row' }, el('span', { class: 'd-k' }, k),
        el('div', { class: 'd-bars' }, el('i', { class: 'b' + (b ? '' : ' zero'), style: `--w:${w(b)}` }, el('em', {}, f(b))), el('i', { class: 'a', style: `--w:${w(a)}` }, el('em', {}, f(a)))),
        el('span', { class: 'd-v' }, ch));
    }));
  box.hidden = false;
}

// ---------- simulate fix ----------
function renderFix() {
  const d = S.replay, btn = $('fix'), note = $('fix-note');
  if (S.live) { btn.disabled = true; note.textContent = 'Watching a live race.'; return; }
  if (d.pair?.role === 'after') {
    btn.hidden = false; btn.disabled = false; btn.textContent = 'Replay the race on the fixed docs';
    note.textContent = 'A recorded re-race: the same three models and task, on a copy of these docs that adds a Markdown twin of every page and an llms.txt. The pages keep their text and links.';
  } else if (d.pair?.role === 'before') {
    btn.hidden = false; btn.disabled = false; btn.textContent = 'Back to the docs as they are';
    // what the ants actually used, counted from this race's steps
    const used = (re) => new Set(d.steps.filter((s) => (s.tool === 'open' || s.tool === 'follow' || s.tool === 'answer') && re.test(s.path || s.arg || '')).map((s) => s.ant)).size;
    const n = d.ants.length;
    note.textContent = `This copy adds a Markdown twin of every page (green squares; made from the JavaScript-rendered text when a page has none without it) and /llms.txt; the pages keep their text and links. In this race ${used(/\.md$/)} of ${n} ants read or cited a Markdown twin and ${used(/\/llms\.txt$/)} of ${n} opened llms.txt.`;
  } else {
    btn.hidden = true; btn.disabled = true;
    note.textContent = 'No re-race on a fixed copy has been recorded for this race yet.';
  }
}
async function goPair(role) {
  const d = S.replay;
  if (!d.pair) return;
  const want = d.pair.role === role ? d.pair.id : null;
  if (!want) return;
  $('fix').disabled = true; hideVerdict();
  try { show(await loadReplay(want), { keepLayout: true }); }
  catch (e) { $('fix').disabled = false; $('fix-note').textContent = `Could not load the recorded re-race (${e.message || e}). Try again in a moment.`; }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('verdict').hidden) hideVerdict(); });
$('copy-fixes').addEventListener('click', async () => {
  const d = S.replay, b = $('copy-fixes');
  if (!d || !S.fixList?.length) return;
  const md = [`## Docs fixes from Ant Farm: ${siteName(d.race.site_slug)}`, `Task the agents tried: ${d.race.task}`, '', ...S.fixList, '', `Ranked by ant deaths. Replay: ${location.origin}/?race=${d.race.id}`].join('\n');
  let ok = false;
  try { await navigator.clipboard.writeText(md); ok = true; } catch {
    const t = el('textarea', { style: 'position:fixed;opacity:0' }); t.value = md; document.body.append(t); t.select();
    try { ok = document.execCommand('copy'); } catch {} t.remove();
  }
  b.textContent = ok ? 'Copied as a Markdown checklist ✓' : 'Copy failed: select the list instead';
  setTimeout(() => { b.textContent = 'Copy as a Markdown checklist'; }, 2500);
});
$('fix').addEventListener('click', () => goPair(S.replay?.pair?.role === 'after' ? 'after' : 'before'));
for (const b of $('variant').querySelectorAll('button')) b.addEventListener('click', () => goPair(b.dataset.role));

// ---------- controls ----------
const setPlaying = (p) => { S.playing = p; $('play').classList.toggle('paused', !p); $('play').setAttribute('aria-label', p ? 'Pause' : 'Play'); };
$('play').addEventListener('click', () => { if (S.ended) { S.vt = 0; S.ended = false; } hideVerdict(); setPlaying(!S.playing); });
$('restart').addEventListener('click', () => { S.vt = 0; S.ended = false; hideVerdict(); setPlaying(true); });
for (const b of document.querySelectorAll('.speed button')) b.addEventListener('click', () => {
  S.speed = Number(b.dataset.speed);
  for (const x of document.querySelectorAll('.speed button')) x.setAttribute('aria-pressed', String(x === b));
});
$('scrub').addEventListener('input', (e) => { if (S.live) return; hideVerdict(); S.vt = (e.target.value / 1000) * (S.tl.duration + 1); S.ended = false; S.forceCards = true; });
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
      if (S.vt >= S.tl.duration + 1) { S.vt = S.tl.duration + 1; S.ended = true; S.forceCards = true; setPlaying(false); const id = S.replay.race.id; setTimeout(() => { if (S.ended && S.replay.race.id === id) showVerdict(); }, 650); }
    }
    applyUpTo(S.vt);
    stage.draw(S.vt, S.ants);
    const total = S.tl.duration;
    $('clock').textContent = S.live ? `${S.vt.toFixed(1)} s · live` : `${Math.min(S.vt, total).toFixed(1)} s / ${total.toFixed(1)} s · ${S.speed}× real time`;
    if (!S.live && document.activeElement !== $('scrub')) $('scrub').value = String(Math.round((S.vt / (total + 1)) * 1000));
    $('scrub').parentElement.style.setProperty('--p', `${Math.min(100, (S.vt / (total + 1)) * 100).toFixed(2)}%`);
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
      S.vt = S.tl.duration + 1; S.ended = true; S.forceCards = true; setPlaying(false); showVerdict();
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
