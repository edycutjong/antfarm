// Stored steps → a timeline of events. Times come from the persisted step timestamps (`at`), so a replay plays on
// the race's real clock (scaled by the speed shown on screen). Nothing is re-ordered, merged or invented.
import { keyOf } from './layout.js';

export const DEAD = {
  empty_js: '0 words without JavaScript',
  dead_link: '404: dead link',
  not_found: '404: does not exist',
  loop: 'loop: same action 3×',
  no_hits: 'search found nothing',
};
/** Plain words for a dead end. A stored error row keeps its real status (steps note it as "dead link (403)"): a bot-wall 403 is shown as 403, never as 404. */
export function deadWhy(e) {
  if (e.kind === 'dead_link') { const m = /\((\d{3})\)/.exec(e.step?.note ?? ''); return m ? `${m[1]}: dead link` : DEAD.dead_link; }
  return DEAD[e.kind];
}
export const TIERS = ['cheap', 'mid', 'top'];

export function pathKey(u) {
  if (!u) return '';
  try { return keyOf(new URL(u, 'https://x.invalid').pathname); } catch { return ''; }
}

export class Timeline {
  constructor(nodes) {
    this.byKey = new Map(nodes.map((n) => [keyOf(n.path), n]));
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.events = [];
    this.lastNode = new Map(); // ant -> node id (or ghost key) at the end of the events so far
    this.duration = 0;
  }

  nodeOf(step) {
    if (step.path) return this.byKey.get(keyOf(step.path))?.id ?? null;
    if (step.page_id != null && this.byId.has(step.page_id)) return step.page_id;
    if (step.tool === 'open' || step.tool === 'follow') return this.byKey.get(pathKey(step.arg))?.id ?? null;
    return null;
  }

  /** Add one stored/streamed step at time t (seconds from race start). Idempotent per (ant, n). */
  add(step, t) {
    if (this.events.some((e) => e.ant === step.ant && e.n === step.n)) return null;
    const kind = step.result_kind;
    const ev = { t, ant: step.ant, n: step.n, tool: step.tool, kind, step, node: null, ghost: null, hits: [], cited: null };
    if (step.tool === 'search') {
      ev.hits = String(step.note || '').split(/\s+/).filter(Boolean).map((p) => this.byKey.get(keyOf(p))?.id).filter((id) => id != null);
    } else if (step.tool === 'answer') {
      ev.cited = this.byKey.get(pathKey(step.arg))?.id ?? null;
    } else if (step.tool === 'open' || step.tool === 'follow') {
      ev.node = this.nodeOf(step);
      if (ev.node == null && kind === 'not_found') ev.ghost = pathKey(step.arg) || '?';
    }
    this.events.push(ev);
    this.events.sort((a, b) => a.t - b.t || a.n - b.n);
    this.duration = Math.max(this.duration, t);
    return ev;
  }

  static fromReplay(replay, nodes) {
    const tl = new Timeline(nodes);
    const t0 = new Date(replay.race.started_at).getTime();
    for (const s of replay.steps) tl.add(s, Math.max(0, (new Date(s.at).getTime() - t0) / 1000));
    const end = replay.race.finished_at ? (new Date(replay.race.finished_at).getTime() - t0) / 1000 : tl.duration;
    tl.duration = Math.max(tl.duration, end);
    return tl;
  }

  eventsFor(ant) { return this.events.filter((e) => e.ant === ant); }
}
