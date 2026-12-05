// Deterministic force layout for a docs graph (no library). Same graph in → same picture out, so a replay and its
// fix re-race line up: pages already placed keep their spot, and only new nodes (Markdown twins, llms.txt) move.

function rng(seed) { // mulberry32
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const keyOf = (path) => String(path || '').replace(/\/index\.(html?|md)$/, '/').replace(/\/$/, '') || '/';

/**
 * @param graph {nodes:[{id,path,kind,twin_of}], edges:[[src,dst]]}
 * @param opts.rootPath  path of the docs root (ants start here)
 * @param opts.prev      Map(pathKey -> {x,y}) of an earlier layout to keep
 * @returns Map(nodeId -> {x,y}) plus .slots {llms:{x,y}} for the llms.txt / ghost position
 */
export function layoutGraph(graph, { rootPath = '/', prev = null, seed = 11 } = {}) {
  const rand = rng(seed);
  const main = graph.nodes.filter((n) => n.kind === 'page' || n.kind === 'missing');
  const idx = new Map(main.map((n, i) => [n.id, i]));
  const N = main.length;
  const adj = main.map(() => new Set());
  for (const [a, b] of graph.edges) {
    const i = idx.get(a), j = idx.get(b);
    if (i === undefined || j === undefined || i === j) continue;
    adj[i].add(j); adj[j].add(i);
  }
  const springs = [];
  for (let i = 0; i < N; i++) for (const j of adj[i]) if (i < j) springs.push([i, j, 0.35 / Math.min(adj[i].size, adj[j].size)]);

  const rootKey = keyOf(rootPath);
  let root = main.findIndex((n) => keyOf(n.path) === rootKey);
  if (root < 0) root = 0;
  // Seed = a radial tree of the URL hierarchy (home → sections → pages), the shape a docs team recognises;
  // forces then relax it: repulsion + collision, a pull along the real links, and a spring to the tree parent.
  const keyIdx = new Map(main.map((n, i) => [keyOf(n.path), i]));
  const parent = new Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    if (i === root) continue;
    let k = keyOf(main[i].path);
    parent[i] = root;
    while (k.includes('/')) { k = k.slice(0, k.lastIndexOf('/')) || '/'; if (keyIdx.has(k) && keyIdx.get(k) !== i) { parent[i] = keyIdx.get(k); break; } if (k === '/') break; }
  }
  const kids = main.map(() => []);
  for (let i = 0; i < N; i++) if (parent[i] >= 0) kids[parent[i]].push(i);
  for (const list of kids) list.sort((a, b) => main[a].path.localeCompare(main[b].path));
  const depth = new Array(N).fill(0), leaves = new Array(N).fill(1);
  const order = [];
  (function walk(i, d) { depth[i] = d; order.push(i); for (const j of kids[i]) walk(j, d + 1); })(root, 0);
  for (let o = order.length - 1; o >= 0; o--) { const i = order[o]; if (kids[i].length) leaves[i] = kids[i].reduce((s, j) => s + leaves[j], 0); }
  for (let i = 0; i < N; i++) if (parent[i] >= 0 && parent[i] !== root) springs.push([i, parent[i], 0.9, 'tree']);
  const R = N > 80 ? 60 : 78; // ring spacing (layout units)
  const x = new Float64Array(N), y = new Float64Array(N), fixed = new Uint8Array(N);
  (function place(i, a0, a1) {
    const kept = prev?.get(keyOf(main[i].path));
    const a = (a0 + a1) / 2, r = depth[i] * R * (depth[i] > 1 ? 0.92 : 1);
    if (kept) { x[i] = kept.x; y[i] = kept.y; fixed[i] = 1; } else { x[i] = Math.cos(a) * r + (rand() - 0.5) * 4; y[i] = Math.sin(a) * r + (rand() - 0.5) * 4; }
    let s = a0;
    for (const j of kids[i]) { const span = ((a1 - a0) * leaves[j]) / leaves[i]; place(j, s, s + span); s += span; }
  })(root, -Math.PI / 2 + 0.35, Math.PI * 1.5 - 0.35);
  const allFixed = fixed.every(Boolean);
  if (!allFixed) {
    const iters = N > 400 ? 120 : 220;
    const vx = new Float64Array(N), vy = new Float64Array(N);
    const charge = -260, L = 40;
    for (let it = 0; it < iters; it++) {
      const alpha = 1 - it / iters;
      vx.fill(0); vy.fill(0);
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          let dx = x[j] - x[i], dy = y[j] - y[i];
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = rand() - 0.5; dy = rand() - 0.5; d2 = 1; }
          if (d2 > 40000) continue;
          const f = (charge * alpha) / d2;
          const d = Math.sqrt(d2);
          const fx = (dx / d) * f, fy = (dy / d) * f;
          vx[i] += fx; vy[i] += fy; vx[j] -= fx; vy[j] -= fy;
          if (d < 30) { const p = ((30 - d) / d) * 0.5; vx[i] -= dx * p; vy[i] -= dy * p; vx[j] += dx * p; vy[j] += dy * p; }
        }
      }
      for (const [i, j, s] of springs) {
        const dx = x[j] - x[i], dy = y[j] - y[i];
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = ((d - L) / d) * s * 0.12 * alpha;
        vx[i] += dx * f; vy[i] += dy * f; vx[j] -= dx * f; vy[j] -= dy * f;
      }
      for (let i = 0; i < N; i++) {
        if (fixed[i] || i === root) continue;
        // keep each page near its depth ring so the tree stays readable
        const r = Math.hypot(x[i], y[i]) || 1, want = depth[i] * R;
        const k = ((want - r) / r) * 0.12 * alpha;
        x[i] += Math.max(-20, Math.min(20, vx[i] + x[i] * k));
        y[i] += Math.max(-20, Math.min(20, vy[i] + y[i] * k));
      }
    }
  }
  const pos = new Map();
  main.forEach((n, i) => pos.set(n.id, { x: x[i], y: y[i] }));

  // llms.txt and "asked for /llms.txt, got 404" share one slot beside the root, outside the rings.
  const rp = pos.get(main[root]?.id) ?? { x: 0, y: 0 };
  const llms = prev?.slots?.llms ?? { x: rp.x, y: rp.y - R * 0.5 };
  // Markdown twins sit beside the page they mirror.
  const twinCount = new Map();
  for (const n of graph.nodes) {
    if (n.kind === 'llms') pos.set(n.id, { ...llms });
    else if (n.kind === 'twin') {
      const of = pos.get(n.twin_of) ?? rp;
      const k = twinCount.get(n.twin_of) ?? 0; twinCount.set(n.twin_of, k + 1);
      const a = Math.PI / 4 + k * 0.7; // below-right of the page: dead-end tags sit above it
      pos.set(n.id, { x: of.x + Math.cos(a) * 15, y: of.y + Math.sin(a) * 15 });
    } else if (!pos.has(n.id)) pos.set(n.id, { x: rp.x + (rand() - 0.5) * 40, y: rp.y + (rand() - 0.5) * 40 });
  }
  pos.slots = { llms };
  pos.root = main[root]?.id ?? null;
  return pos;
}
