// Canvas stage: the docs as a force graph, one coloured ant per model with a fading trail, dead ends glowing red
// with the reason in plain words. Everything drawn is a pure function of the replay time `vt`, so scrubbing is exact.
import { DEAD, deadWhy } from './timeline.js';
import { keyOf } from './layout.js';

export const COLORS = { cheap: '#3fd6c6', mid: '#f4c152', top: '#b69cff' };
const SHORT = { empty_js: 'needs JavaScript', dead_link: '404', not_found: '404', loop: 'loop', no_hits: 'no hits' };
const RED = '#ff5a4f', SAND = '#eadcbf', GREEN = '#86e08a';
const TRAVEL = 0.9; // seconds of race time an ant spends walking to its next page
const ease = (u) => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2);
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a, b, f) => { const p = hex(a), q = hex(b); return `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * f)).join(',')})`; };
// each ant walks a lane a few pixels off the page centres, so three ants on one page stay three ants
const LANE = { cheap: [-5, -3], mid: [0, 5], top: [5, -3] };

const label = (path, root) => {
  const k = keyOf(path), r = keyOf(root);
  if (k === r) return 'home';
  const rest = k.startsWith(r + '/') ? k.slice(r.length + 1) : k.replace(/^\//, '');
  return rest.split('/').pop() || rest;
};

export class Stage {
  constructor(canvas, tooltip) {
    this.c = canvas; this.ctx = canvas.getContext('2d');
    this.tip = tooltip;
    this.layer = document.createElement('canvas');
    this.graph = null; this.pos = null; this.tl = null; this.outcomes = {};
    this.hover = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; });
  }

  setScene({ graph, pos, timeline, rootPath, outcomes = {}, stalePaths = [] }) {
    this.graph = graph; this.pos = pos; this.tl = timeline; this.root = rootPath; this.outcomes = outcomes;
    // pages the AX report blames for copied outdated values, and pages the fix copy gave a Markdown twin
    this.stale = new Set(graph.nodes.filter((n) => stalePaths.includes(keyOf(n.path))).map((n) => n.id));
    this.twinned = new Set(graph.nodes.filter((n) => n.kind === 'twin' && n.twin_of != null).map((n) => n.twin_of));
    this.nodes = graph.nodes.map((n) => ({
      ...n, ...pos.get(n.id),
      r: n.kind === 'page' ? 3.2 + Math.min(5.5, Math.sqrt(n.words_nojs || 0) / 5) : n.kind === 'missing' ? 3.4 : n.kind === 'llms' ? 6 : 2.6,
      jsOnly: n.kind === 'page' && !n.words_nojs && (n.words_js || 0) > 0,
      name: n.kind === 'llms' ? 'llms.txt' : n.kind === 'twin' ? 'md' : label(n.path, rootPath),
    }));
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.fit(); this.paintLayer();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const { width, height } = this.c.getBoundingClientRect();
    if (!width || !height) return;
    this.c.width = Math.round(width * dpr); this.c.height = Math.round(height * dpr);
    this.dpr = dpr; this.w = width; this.h = height;
    if (this.nodes) { this.fit(); this.paintLayer(); }
  }

  fit() {
    if (!this.w) return;
    const pts = [...this.nodes, this.pos.slots?.llms].filter(Boolean);
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    // room above for dead-end tags, below for answer flags (up to three stacked) and the legend
    const narrow = this.w < 560;
    const padX = narrow ? 30 : 56, top = narrow ? 34 : 44, bottom = narrow ? 70 : 84;
    const s = Math.min((this.w - padX * 2) / Math.max(1, maxX - minX), (this.h - top - bottom) / Math.max(1, maxY - minY), 3.2);
    this.s = s;
    this.antScale = Math.max(1.05, Math.min(1.9, Math.min(this.w, this.h * 1.6) / 500));
    this.ox = (this.w - (maxX - minX) * s) / 2 - minX * s;
    this.oy = top + (this.h - top - bottom - (maxY - minY) * s) / 2 - minY * s;
  }
  X(x) { return this.ox + x * this.s; }
  Y(y) { return this.oy + y * this.s; }
  at(id, ghost) {
    if (id != null && this.byId.has(id)) { const n = this.byId.get(id); return { x: this.X(n.x), y: this.Y(n.y) }; }
    if (ghost) { const p = this.pos.slots.llms; return { x: this.X(p.x), y: this.Y(p.y) }; }
    return null;
  }

  paintLayer() {
    if (!this.w || !this.nodes) return;
    const L = this.layer, dpr = this.dpr;
    L.width = this.c.width; L.height = this.c.height;
    const g = L.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    this.sand(g);
    const E = this.graph.edges.length;
    g.strokeStyle = `rgba(234,220,191,${Math.max(0.02, Math.min(0.09, 0.7 / Math.sqrt(E + 1)))})`;
    g.lineWidth = 1;
    g.beginPath();
    for (const [a, b] of this.graph.edges) {
      const p = this.byId.get(a), q = this.byId.get(b);
      if (!p || !q) continue;
      g.moveTo(this.X(p.x), this.Y(p.y)); g.lineTo(this.X(q.x), this.Y(q.y));
    }
    g.stroke();
    // twins hang off their page on a dashed thread
    g.setLineDash([2, 3]); g.strokeStyle = 'rgba(134,224,138,.45)'; g.beginPath();
    for (const n of this.nodes) if (n.kind === 'twin' && this.byId.get(n.twin_of)) {
      const p = this.byId.get(n.twin_of); g.moveTo(this.X(p.x), this.Y(p.y)); g.lineTo(this.X(n.x), this.Y(n.y));
    }
    g.stroke(); g.setLineDash([]);
    const many = this.nodes.length > 70;
    for (const n of this.nodes) {
      const x = this.X(n.x), y = this.Y(n.y);
      g.beginPath();
      if (n.kind === 'llms') { g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.closePath(); g.fillStyle = GREEN; g.fill(); }
      else if (n.kind === 'twin') { g.rect(x - 2.4, y - 2.4, 4.8, 4.8); g.fillStyle = 'rgba(134,224,138,.85)'; g.fill(); }
      else if (n.kind === 'missing') { g.setLineDash([2, 2]); g.arc(x, y, n.r, 0, Math.PI * 2); g.strokeStyle = 'rgba(234,220,191,.45)'; g.stroke(); g.setLineDash([]); }
      else if (n.jsOnly) { g.arc(x, y, n.r, 0, Math.PI * 2); g.fillStyle = '#100e0a'; g.fill(); g.lineWidth = 1.6; g.strokeStyle = SAND; g.stroke(); g.lineWidth = 1; }
      else { g.arc(x, y, n.r, 0, Math.PI * 2); g.fillStyle = n.orphan ? 'rgba(234,220,191,.55)' : SAND; g.fill(); }
      if (n.id === this.pos.root) { g.beginPath(); g.arc(x, y, n.r + 4, 0, Math.PI * 2); g.strokeStyle = 'rgba(234,220,191,.7)'; g.lineWidth = 1.4; g.stroke(); g.lineWidth = 1; }
      if (n.orphan && n.kind === 'page') { g.beginPath(); g.setLineDash([1.5, 2.5]); g.arc(x, y, n.r + 3.5, 0, Math.PI * 2); g.strokeStyle = 'rgba(234,220,191,.5)'; g.stroke(); g.setLineDash([]); }
    }
    // labels: the pages the ants touched first, then the rest; each takes the first free spot (below, above, right,
    // left) clear of every node and label already placed. On a phone only the touched pages are named.
    this.labelRects = [];
    if (many) return;
    const touched = new Set();
    for (const e of this.tl?.events ?? []) { if (e.node != null) touched.add(e.node); if (e.cited != null) touched.add(e.cited); }
    const narrow = this.w < 560;
    const dots = this.nodes.map((n) => ({ x: this.X(n.x) - n.r - 1, y: this.Y(n.y) - n.r - 1, w: 2 * n.r + 2, h: 2 * n.r + 2 }));
    g.font = '600 10.5px "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif';
    const seen = new Set();
    for (const e of this.tl?.events ?? []) {
      if (!DEAD[e.kind]) continue;
      const key = e.node ?? 'ghost:' + e.ghost; if (seen.has(key)) continue; seen.add(key);
      const p = this.at(e.node, e.ghost); if (!p) continue;
      const tw = g.measureText((e.ghost ? `${e.ghost}: ` : '') + deadWhy(e)).width + 40;
      dots.push({ x: p.x - tw / 2, y: p.y - this.lift() - 11, w: tw, h: 22 });
    }
    for (const e of this.tl?.events ?? []) {
      if (e.tool !== 'answer' || e.cited == null || !this.stale.has(e.cited) || this.outcomes[e.ant]?.solved || seen.has(e.cited)) continue;
      seen.add(e.cited);
      const p = this.at(e.cited); if (!p) continue;
      const tw = g.measureText('outdated page: old values copied').width + 40;
      dots.push({ x: p.x - tw / 2, y: p.y - this.lift() - 11, w: tw, h: 22 });
    }
    const rank = (n) => (n.id === this.pos.root ? 0 : touched.has(n.id) ? 1 : n.kind === 'llms' ? 1 : 2);
    const queue = this.nodes.filter((n) => n.kind !== 'twin').sort((a, b) => rank(a) - rank(b) || b.r - a.r);
    const clash = (r) => [...this.labelRects, ...dots].some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
    let llmsNamed = false;
    for (const n of queue) {
      if (n.kind === 'llms') { if (llmsNamed) continue; llmsNamed = true; }
      const must = rank(n) < 2;
      if (narrow && !must) continue;
      const x = this.X(n.x), y = this.Y(n.y);
      const font = `${n.name === 'home' ? 650 : must ? 540 : 440} ${narrow ? 10.5 : 11.5}px "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif`;
      g.font = font;
      const lw = g.measureText(n.name).width, lh = 12;
      const spots = [[x - lw / 2, y + n.r + 3], [x - lw / 2, y - n.r - 3 - lh], [x + n.r + 4, y - lh / 2], [x - n.r - 4 - lw, y - lh / 2]]
        .map(([lx, ly]) => ({ x: Math.max(3, Math.min(this.w - lw - 3, lx)), y: ly, w: lw, h: lh }));
      const spot = spots.find((r) => !clash(r)) ?? (must && (!narrow || n.id === this.pos.root) ? spots[0] : null);
      if (!spot) continue;
      const fill = n.kind === 'llms' ? GREEN : must ? 'rgba(240,228,204,.92)' : 'rgba(234,220,191,.62)';
      const label = { ...spot, must, text: n.name, font, fill };
      this.label(g, label);
      this.labelRects.push(label);
    }
  }

  /** The world: an ant farm's glass. Faint sand strata and grain (seeded, so every repaint is the same), lit from the top. */
  sand(g) {
    const { w, h } = this;
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 9; i++) {
      const y0 = h * (0.08 + i * 0.11), amp = 6 + rnd() * 10, ph = rnd() * 6, fq = 1.5 + rnd() * 2;
      g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w; x += 16) g.lineTo(x, y0 + Math.sin(x / w * Math.PI * fq + ph) * amp);
      g.lineTo(w, h); g.closePath();
      g.fillStyle = `rgba(${i % 2 ? '244,193,82' : '160,120,60'},${0.024 + rnd() * 0.02})`; g.fill();
      g.strokeStyle = 'rgba(244,193,82,.075)'; g.lineWidth = 1; g.beginPath();
      for (let x = 0; x <= w; x += 16) g[x ? 'lineTo' : 'moveTo'](x, y0 + Math.sin(x / w * Math.PI * fq + ph) * amp);
      g.stroke();
    }
    const n = Math.round((w * h) / 1400);
    for (let i = 0; i < n; i++) { g.fillStyle = `rgba(234,220,191,${0.03 + rnd() * 0.05})`; g.fillRect(rnd() * w, rnd() * h, 1, 1); }
  }

  /** Ant state at time vt: position, heading, trail of visited points with their visit times. */
  antAt(ant, vt) {
    const evs = this.tl.eventsFor(ant).filter((e) => e.node != null || e.ghost);
    const start = this.at(this.pos.root, null);
    let from = start, fromT = 0, cur = start, heading = 0, moving = false;
    const trail = [{ ...start, t: 0 }];
    for (const e of evs) {
      const p = this.at(e.node, e.ghost);
      if (!p) continue;
      const leave = Math.max(fromT, e.t - TRAVEL);
      if (vt >= e.t) { trail.push({ ...p, t: e.t }); heading = Math.atan2(p.y - from.y, p.x - from.x) || heading; from = p; fromT = e.t; cur = p; continue; }
      if (vt > leave) {
        const u = ease((vt - leave) / Math.max(0.01, e.t - leave));
        cur = { x: from.x + (p.x - from.x) * u, y: from.y + (p.y - from.y) * u };
        heading = Math.atan2(p.y - from.y, p.x - from.x); moving = true;
        trail.push({ ...cur, t: vt });
      }
      break;
    }
    const [lx, ly] = (LANE[ant] ?? [0, 0]).map((v) => v * (this.antScale ?? 1));
    const off = (p) => ({ ...p, x: p.x + lx, y: p.y + ly });
    return { cur: off(cur), heading, trail: trail.map(off), moving };
  }

  draw(vt, ants) {
    const g = this.ctx, dpr = this.dpr;
    if (!this.w || !this.nodes) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.c.width, this.c.height);
    g.drawImage(this.layer, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const evs = this.tl.events.filter((e) => e.t <= vt);
    const pulse = (Date.now() % 1400) / 1400;

    // search: thin flashes from the ant to each hit, for a moment
    for (const e of evs) {
      if (e.tool !== 'search' || vt - e.t > 1.6) continue;
      const a = this.antAt(e.ant, e.t).cur, fade = 1 - (vt - e.t) / 1.6;
      g.strokeStyle = COLORS[e.ant] ?? SAND; g.globalAlpha = 0.5 * fade; g.lineWidth = 1;
      for (const id of e.hits) { const p = this.at(id); if (!p) continue; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(p.x, p.y); g.stroke(); g.beginPath(); g.arc(p.x, p.y, 6, 0, Math.PI * 2); g.stroke(); }
      g.beginPath(); g.arc(a.x, a.y, 8 + 26 * (1 - fade), 0, Math.PI * 2); g.stroke();
      g.globalAlpha = 1;
    }

    // dead ends: red glow + reason in plain words (one tag per place, a dot per ant that met it). A wrong answer copied
    // from an outdated page marks that page too: the ant didn't hit a wall there, it was misled there.
    this.placed = [];
    const narrow = this.w < 560;
    const dead = new Map();
    const mark = (key, e, ant, text) => { const d = dead.get(key) ?? dead.set(key, { e, ants: [], first: e.t, text }).get(key); if (!d.ants.includes(ant)) d.ants.push(ant); };
    for (const e of evs) {
      if (DEAD[e.kind]) {
        const twin = e.kind === 'empty_js' && this.twinned.has(e.node) ? ' · .md twin added' : '';
        const why = narrow ? (e.kind === 'dead_link' ? (deadWhy(e).split(':')[0]) : SHORT[e.kind]) : deadWhy(e);
        mark(e.node ?? 'ghost:' + e.ghost, e, e.ant, (e.ghost ? `${e.ghost}: ${why}` : why) + (narrow ? '' : twin));
        if (twin || (e.kind === 'empty_js' && this.twinned.has(e.node))) dead.get(e.node ?? 'ghost:' + e.ghost).eased = true;
      } else if (e.tool === 'answer' && e.cited != null && this.stale.has(e.cited) && this.outcomes[e.ant] && !this.outcomes[e.ant].solved) {
        mark(e.cited, { ...e, node: e.cited }, e.ant, narrow ? 'outdated page' : 'outdated page: old values copied');
      }
    }
    for (const [, d] of dead) {
      const p = this.at(d.e.node, d.e.ghost); if (!p) continue;
      const age = vt - d.first, flash = Math.max(0, 1 - age / 0.8);
      const r = 9 + 4 * Math.sin(pulse * Math.PI * 2) + 14 * flash;
      const grd = g.createRadialGradient(p.x, p.y, 2, p.x, p.y, r + 8);
      grd.addColorStop(0, 'rgba(255,90,79,.55)'); grd.addColorStop(1, 'rgba(255,90,79,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(p.x, p.y, r + 8, 0, Math.PI * 2); g.fill();
      g.strokeStyle = RED; g.lineWidth = 1.6; g.beginPath(); g.arc(p.x, p.y, 7, 0, Math.PI * 2); g.stroke(); g.lineWidth = 1;
    }

    // trails (a pheromone line: faint thread + dots, fading with age), then the ants on top
    const drawn = ants.map((ant) => ({ ant, ...this.antAt(ant, vt) }));
    g.lineCap = 'round';
    for (const { ant, trail } of drawn) {
      const col = COLORS[ant] ?? SAND;
      for (let i = 1; i < trail.length; i++) {
        const age = vt - trail[i].t, a = Math.max(0.18, 0.9 - age * 0.05);
        g.strokeStyle = col;
        g.globalAlpha = a * 0.28; g.lineWidth = 1.2; g.setLineDash([]);
        g.beginPath(); g.moveTo(trail[i - 1].x, trail[i - 1].y); g.lineTo(trail[i].x, trail[i].y); g.stroke();
        g.globalAlpha = a; g.lineWidth = 2.6; g.setLineDash([0.01, 6.5]); g.lineDashOffset = 0;
        g.beginPath(); g.moveTo(trail[i - 1].x, trail[i - 1].y); g.lineTo(trail[i].x, trail[i].y); g.stroke();
      }
      g.setLineDash([]); g.globalAlpha = 1; g.lineWidth = 1;
    }
    g.lineCap = 'butt';
    for (const l of this.labelRects ?? []) if (l.must) this.label(g, l);
    // the ants; a finished ant sinks below the moving ones
    const order = (d) => (this.antState(d.ant, vt, d.moving).kind === 'dead' ? 0 : 1);
    for (const d of drawn.sort((p, q) => order(p) - order(q))) this.drawAnt(g, d.cur.x, d.cur.y, d.heading, COLORS[d.ant] ?? SAND, this.antState(d.ant, vt, d.moving), vt);
    // then the tags above them, so a paused frame always reads (each dead-end tag flies above its page, clear of
    // the ant that met it there)
    for (const [, d] of dead) { const p = this.at(d.e.node, d.e.ghost); if (p) this.tag(g, p.x, p.y - this.lift(), d.text, d.eased ? '#ff8a80' : RED, '#1a0606', d.ants, !!d.eased, 'center', -1, true, p.y - 8); }
    // answers: one chip per page and result, with a dot per ant (graded outcome, never the model's own claim)
    const flags = new Map();
    for (const e of evs) {
      if (e.tool !== 'answer') continue;
      const out = this.outcomes[e.ant]; if (!out) continue;
      const k = `${e.cited ?? 'ant:' + e.ant}|${out.label}`;
      const f = flags.get(k) ?? flags.set(k, { e, out, ants: [] }).get(k);
      f.ants.push(e.ant);
    }
    for (const [, f] of flags) {
      const p = this.at(f.e.cited) ?? this.antAt(f.e.ant, vt).cur;
      const ok = f.out.outcome === 'solved';
      const lab = narrow ? (ok ? 'solved' : f.out.label.replace(/^missing (\d+) of (\d+) facts$/, '$1/$2 facts missing')) : f.out.label;
      this.tag(g, p.x + 6 + 10 * (this.antScale ?? 1), p.y + 6, `${ok ? '✓' : '✕'} ${lab}`, ok ? GREEN : COLORS[f.ants[0]], '#0d0b08', f.ants, true, 'left', 1, 'all');
    }
    // a page's name stays readable when an ant stands on it
    const reach = 14 * (this.antScale ?? 1);
    for (const l of this.labelRects ?? []) {
      if (l.must && drawn.some(({ cur }) => cur.x + reach > l.x && cur.x - reach < l.x + l.w && cur.y + reach > l.y && cur.y - reach < l.y + l.h)) this.label(g, l);
    }

    if (this.hover) { const p = this.at(this.hover.id); g.strokeStyle = SAND; g.beginPath(); g.arc(p.x, p.y, this.hover.r + 4, 0, Math.PI * 2); g.stroke(); }
  }

  /** How far above its page a dead-end tag flies: clear of an ant standing on that page. */
  lift() { return 16 + 11 * (this.antScale ?? 1); }

  label(g, l) {
    g.font = l.font; g.textAlign = 'left'; g.lineJoin = 'round'; g.lineWidth = 3.5; g.strokeStyle = 'rgba(15,12,8,.94)';
    g.strokeText(l.text, l.x, l.y + 10); g.fillStyle = l.fill; g.fillText(l.text, l.x, l.y + 10); g.lineWidth = 1;
  }

  /** What an ant is doing at vt, from its own events: walking, stumbling on a dead end (red for a moment), or finished.
   *  Finished = its graded outcome (never the model's claim): solved → green, not solved → it dies where it stopped. */
  antState(ant, vt, moving) {
    const evs = this.tl.eventsFor(ant).filter((e) => e.t <= vt);
    const out = this.outcomes[ant];
    const ans = evs.find((e) => e.tool === 'answer');
    const endT = ans ? ans.t : out && vt >= this.tl.duration ? this.tl.duration : null;
    if (endT != null && out) return { kind: out.solved ? 'solved' : 'dead', since: vt - endT };
    const hit = [...evs].reverse().find((e) => DEAD[e.kind]);
    if (hit && vt - hit.t < 1.6) return { kind: 'stumble', since: vt - hit.t, moving };
    return { kind: moving ? 'walk' : 'read', since: 0, moving };
  }

  /** An ant, drawn: gaster, petiole, thorax, head, elbowed antennae, six legs in a tripod gait. */
  drawAnt(g, x, y, a, col, st, vt) {
    const k = this.antScale ?? 1;
    const now = Date.now() / 1000;
    let body = col, glow = col, rot = a, curl = 0, legSwing = 0, ant = 0;
    if (st.kind === 'walk' || (st.kind === 'stumble' && st.moving)) legSwing = Math.sin(vt * 16);
    if (st.kind === 'read') ant = Math.sin(now * 3.1) * 0.35;
    if (st.kind === 'stumble') { const f = Math.max(0, 1 - st.since / 1.6); body = mix(col, RED, Math.min(1, f * 1.6)); glow = RED; x += Math.sin(st.since * 55) * 1.6 * f; }
    if (st.kind === 'dead') { const f = Math.min(1, st.since / 0.7); body = mix(col, '#7d231c', f); glow = '#000000'; rot = a + 0.9 * ease(f); curl = f; }
    if (st.kind === 'solved') { const f = Math.min(1, st.since / 0.5); body = mix(col, GREEN, f); glow = GREEN; ant = Math.sin(now * 5) * 0.5 * f; }

    // a burst where the ant finished: green ring for a solve, red puff for a death
    if ((st.kind === 'solved' || st.kind === 'dead') && st.since < 1.3) {
      const u = st.since / 1.3;
      g.strokeStyle = st.kind === 'solved' ? GREEN : RED; g.globalAlpha = (1 - u) * 0.9; g.lineWidth = 2 * (1 - u) + 0.5;
      g.beginPath(); g.arc(x, y, 8 + 34 * ease(u) * k, 0, Math.PI * 2); g.stroke();
      if (st.kind === 'solved') { g.beginPath(); g.arc(x, y, 4 + 20 * ease(u) * k, 0, Math.PI * 2); g.stroke(); }
      g.globalAlpha = 1; g.lineWidth = 1;
    }
    g.save(); g.translate(x, y); g.rotate(rot); g.scale(k, k);
    g.lineCap = 'round'; g.lineJoin = 'round';
    // legs: [hip x, knee, foot] per pair; tripod gait = front+back on one side swing with the middle on the other
    const legs = [[1.6, [3.4, 3.4], [6.2, 6.0]], [0.4, [0.8, 3.9], [0.4, 7.2]], [-0.8, [-2.0, 3.6], [-5.2, 6.4]]];
    const legPath = (side, hx, kx, ky, fx, fy, ph) => {
      g.beginPath();
      if (curl) { const c = curl; g.moveTo(hx, 0); g.quadraticCurveTo(hx + (kx - hx) * (1 - c * 0.4), side * (ky * (1 - c * 0.35)), hx + (fx - hx) * (1 - c * 0.75), side * fy * (1 - c * 0.62)); }
      else { g.moveTo(hx, 0); g.lineTo(kx + ph * 0.9, side * ky); g.lineTo(fx + ph * 2.2, side * fy); }
    };
    g.strokeStyle = 'rgba(8,6,4,.8)'; g.lineWidth = 2.4;
    for (const side of [-1, 1]) legs.forEach(([hx, [kx, ky], [fx, fy]], i) => { legPath(side, hx, kx, ky, fx, fy, ((i % 2 === 0) === (side === 1) ? 1 : -1) * legSwing); g.stroke(); });
    g.strokeStyle = st.kind === 'dead' ? '#ff8a80' : body; g.lineWidth = 1.15;
    for (const side of [-1, 1]) legs.forEach(([hx, [kx, ky], [fx, fy]], i) => {
      const ph = ((i % 2 === 0) === (side === 1) ? 1 : -1) * legSwing;
      g.beginPath();
      if (curl) { // dead: legs fold in, tips curl
        const c = curl;
        g.moveTo(hx, 0); g.quadraticCurveTo(hx + (kx - hx) * (1 - c * 0.4), side * (ky * (1 - c * 0.35)), hx + (fx - hx) * (1 - c * 0.75), side * fy * (1 - c * 0.62));
      } else { g.moveTo(hx, 0); g.lineTo(kx + ph * 0.9, side * ky); g.lineTo(fx + ph * 2.2, side * fy); }
      g.stroke();
    });
    // antennae (elbowed); they droop on a dead ant
    g.lineWidth = 0.9;
    for (const side of [-1, 1]) {
      const w = side * ant, droop = curl * 1.8;
      g.beginPath(); g.moveTo(5.6, side * 0.8); g.lineTo(8.2 - droop, side * (2.4 + droop * 0.6) + w); g.lineTo(10.8 - droop * 2, side * (1.6 + droop) + w * 1.6); g.stroke();
    }
    const segs = [[-5.4, 4.4, 3.2], [-2.0, 0.9, 0.8], [0.6, 2.6, 1.7], [4.6, 2.2, 2.0]];
    g.fillStyle = 'rgba(8,6,4,.85)';
    for (const [cx, rx, ry] of segs) { g.beginPath(); g.ellipse(cx, 0, rx + 0.9, ry + 0.9, 0, 0, Math.PI * 2); g.fill(); }
    g.shadowColor = glow; g.shadowBlur = st.kind === 'dead' ? 6 : 12; g.fillStyle = body;
    for (const [cx, rx, ry] of segs) { g.beginPath(); g.ellipse(cx, 0, rx, ry, 0, 0, Math.PI * 2); g.fill(); }
    if (st.kind === 'dead') { g.shadowBlur = 0; g.strokeStyle = '#ff8a80'; g.lineWidth = 0.7; for (const [cx, rx, ry] of segs) { g.beginPath(); g.ellipse(cx, 0, rx, ry, 0, 0, Math.PI * 2); g.stroke(); } }
    g.shadowBlur = 0;
    // a sheen on the gaster so the body reads as a body, not a dot
    g.fillStyle = 'rgba(255,255,255,.22)'; g.beginPath(); g.ellipse(-5.9, -1.2, 1.9, 0.9, -0.2, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  /** A label chip. Chips never overlap each other: a chip that would land on one already drawn this frame moves
   *  away by its own height (up for dead-end tags, down for answer chips), and flips direction at the stage edge. */
  tag(g, x, y, text, bg, fg, dots = [], outline = false, align = 'center', dir = 1, avoidLabels = false, anchorY = null) {
    g.font = '600 10.5px "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif';
    const w = g.measureText(text).width + 12 + dots.length * 8, h = 17;
    let left = Math.max(4, Math.min(this.w - w - 4, align === 'left' ? x : x - w / 2));
    let top = Math.max(4, Math.min(this.h - h - 4, y - h / 2));
    const labels = (this.labelRects ?? []).filter((r) => avoidLabels === 'all' || r.must);
    const obstacles = avoidLabels ? [...(this.placed ?? []), ...labels] : (this.placed ?? []);
    const hits = (t) => obstacles.some((r) => left < r.x + r.w + 2 && left + w + 2 > r.x && t < r.y + r.h + 2 && t + h + 2 > r.y);
    for (let i = 0; i < 8 && hits(top); i++) {
      let next = top + dir * (h + 3);
      if (next < 4 || next > this.h - h - 4) { dir = -dir; next = top + dir * (h + 3); }
      top = next;
    }
    (this.placed ??= []).push({ x: left, y: top, w, h });
    // pushed away from its page: a thin leader line keeps the tag attached to it
    const ay = anchorY ?? (align === 'left' ? y : y + 16), cy = top + h / 2;
    if (anchorY != null || Math.abs(cy - y) > h) {
      g.strokeStyle = bg; g.globalAlpha = 0.7; g.lineWidth = 1;
      g.beginPath(); g.moveTo(align === 'left' ? x - 4 : x, ay); g.lineTo(align === 'left' ? left : left + w / 2, cy > ay ? top : top + h); g.stroke();
      g.globalAlpha = 1;
    }
    g.beginPath(); g.roundRect(left, top, w, h, 4);
    if (outline) { g.fillStyle = 'rgba(13,11,8,.92)'; g.fill(); g.strokeStyle = bg; g.stroke(); g.fillStyle = bg; }
    else { g.fillStyle = bg; g.fill(); g.fillStyle = fg; }
    g.textAlign = 'left'; g.fillText(text, left + 6, top + 12);
    left += g.measureText(text).width + 10;
    for (const d of dots) { g.beginPath(); g.arc(left + 3, top + h / 2, 3, 0, Math.PI * 2); g.fillStyle = COLORS[d] ?? SAND; g.fill(); g.strokeStyle = 'rgba(0,0,0,.5)'; g.stroke(); left += 8; }
  }

  onMove(e) {
    if (!this.nodes) return;
    const r = this.c.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bd = 14 * 14;
    for (const n of this.nodes) { const dx = this.X(n.x) - mx, dy = this.Y(n.y) - my, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = n; } }
    this.hover = best;
    if (!best) { this.tip.hidden = true; return; }
    const words = best.kind === 'missing' ? `${best.status && best.status !== 200 ? best.status : 404}: no page here`
      : best.jsOnly ? `0 words without JavaScript (${best.words_js} with)`
      : `${best.words_nojs} words without JavaScript`;
    const extra = [best.orphan && best.kind === 'page' ? 'no page links here (orphan)' : '', best.kind === 'twin' ? 'Markdown twin (added by the fix)' : '', best.kind === 'llms' ? 'index for agents (added by the fix)' : ''].filter(Boolean).join(' · ');
    this.tip.innerHTML = '';
    const b = document.createElement('b'); b.textContent = best.path; this.tip.append(b);
    const s = document.createElement('span'); s.textContent = [best.title?.replace(/ · .*$/, ''), words, extra].filter(Boolean).join(' · '); this.tip.append(s);
    this.tip.style.left = `${Math.min(mx + 14, r.width - 260)}px`; this.tip.style.top = `${my + 14}px`;
    this.tip.hidden = false;
  }
}
