// Ant Farm server (Netlify Server, plain handler — no framework adapter).
// Runs races (long loops are fine here: 30-minute requests, background work via waitUntil) and pushes every step
// over WebSocket to whoever watches the race. Every step is also in Netlify Database, so polling/replay never depend on the socket.
import { upgradeWebSocket, getWebSockets, onShutdown } from '@netlify/server';
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { runAnt, MAX_STEPS } from '../../src/ant.mjs';
import { providerOf } from '../../src/providers.mjs';
import { store, sql, getSite, ingestSite, saveRace, saveStep, startAnt, saveAnt, finishRace, renameSite, getRace, getGraph, getStepsSince, getPair, listRaces, getRecord } from '../../src/store-pg.mjs';
import { buildReport } from '../../src/report.mjs';
import prices from '../../data/prices.json' with { type: 'json' };
import tiers from '../../data/tiers.json' with { type: 'json' };
import { buildLlmsTxtCopy } from '../../src/fixes.mjs';
import { estimateCredits } from '../../src/cost.mjs';
import tasks from '../../data/tasks.json' with { type: 'json' };
import buildInfo from '../../src/build-info.json' with { type: 'json' };

const startedAt = new Date();
const watchers = new Map(); // raceId -> Set<WebSocket>

onShutdown(() => {
  for (const s of getWebSockets()) s.close(1012, 'Server restarting');
});

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

function isAdmin(req) {
  const want = process.env.ANTFARM_ADMIN_TOKEN;
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || !got || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

function broadcast(raceId, msg) {
  const set = watchers.get(raceId);
  if (!set) return;
  const data = JSON.stringify(msg);
  for (const s of set) { try { s.send(data); } catch { /* closed */ } }
}

function wsHandler(req, url) {
  const { socket, response } = upgradeWebSocket(req);
  const t5 = Number(url.searchParams.get('t5') || 0);
  const race = url.searchParams.get('race');
  if (t5) {
    // Day-0 T5: hold a loop for t5 seconds and push a tick every 5 s.
    const t0 = Date.now();
    let n = 0;
    const timer = setInterval(() => {
      n++;
      const elapsed = Math.round((Date.now() - t0) / 1000);
      try { socket.send(JSON.stringify({ tick: n, elapsed, startedAt })); } catch { clearInterval(timer); }
      if (elapsed >= t5) { clearInterval(timer); socket.close(1000, 'done'); }
    }, 5000);
    socket.addEventListener('close', () => clearInterval(timer));
  } else if (race) {
    (watchers.get(race) ?? watchers.set(race, new Set()).get(race)).add(socket);
    socket.addEventListener('close', () => watchers.get(race)?.delete(socket));
    socket.send(JSON.stringify({ type: 'hello', race }));
  } else {
    socket.close(1008, 'pass ?race=<id>');
  }
  return response;
}

async function runRace({ site, task, ants, maxSteps, mode, note, usdCap }, emit) {
  const id = `${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`;
  await saveRace({ id, site_id: site.id, task_id: task.id, task: task.prompt, mode, note });
  emit({ type: 'race', id, site: site.slug, task: task.id, maxSteps, ants: ants.map((a) => ({ ant: a.ant, model: a.model, provider: providerOf(a.model) })) });
  const results = await Promise.all(ants.map(async (a) => {
    await startAnt(id, { ant: a.ant, model: a.model, provider: providerOf(a.model) });
    const row = await runAnt({
      store, site, task, ant: a.ant, model: a.model, effort: a.effort, maxSteps, usdCap: a.usd_cap ?? usdCap,
      onStep: async (s) => { await saveStep(id, a.ant, s); emit({ type: 'step', race: id, ant: a.ant, ...s }); },
    });
    await saveAnt(id, row);
    emit({ type: 'ant', race: id, ...row, est_credits: +estimateCredits(row.est_usd).toFixed(4) });
    return row;
  }));
  await finishRace(id);
  const usd = results.reduce((s, r) => s + r.est_usd, 0);
  const summary = { type: 'done', race: id, est_usd: +usd.toFixed(6), est_credits: +estimateCredits(usd).toFixed(4), outcomes: Object.fromEntries(results.map((r) => [r.ant, r.outcome])) };
  emit(summary);
  return summary;
}

export default async function handler(req, context) {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === '/ws') {
    if ((req.headers.get('upgrade') || '').toLowerCase() === 'websocket') return wsHandler(req, url);
    // Not an upgrade: say so plainly (clients fall back to polling /api/race/:id/steps).
    return json({ error: 'WebSocket upgrade required', upgrade: req.headers.get('upgrade'), connection: req.headers.get('connection'), key: !!req.headers.get('sec-websocket-key') }, 426);
  }

  if (path === '/api/health') {
    let db = null;
    try { db = (await sql`SELECT count(*)::int AS sites FROM sites`)[0]; } catch (e) { db = { error: String(e.message || e).slice(0, 200) }; }
    return json({
      ok: true, build: buildInfo.builtAt, startedAt, uptimeS: Math.round((Date.now() - startedAt) / 1000), node: process.version,
      gatewayEnv: { openai: !!process.env.OPENAI_BASE_URL, anthropic: !!process.env.ANTHROPIC_BASE_URL, gemini: !!process.env.GOOGLE_GEMINI_BASE_URL, netlify: !!process.env.NETLIFY_AI_GATEWAY_URL },
      db, dbSource: process.env.NETLIFY_DB_URL ? 'netlify' : process.env.ANTFARM_PREVIEW_DB_URL ? 'preview-branch' : 'none',
    });
  }

  const m = path.match(/^\/api\/race\/([\w-]+)$/);
  if (m && req.method === 'GET') {
    const r = await getRace(m[1]);
    return r ? json(r) : json({ error: 'not found' }, 404);
  }

  // Polling path (no socket, or a socket on another Server instance): steps persisted since ?after=<ISO time>.
  const ms = path.match(/^\/api\/race\/([\w-]+)\/steps$/);
  if (ms && req.method === 'GET') {
    const r = await getStepsSince(ms[1], url.searchParams.get('after'));
    return r ? json(r) : json({ error: 'not found' }, 404);
  }

  // A replay = the stored race + the graph it ran on + the AX report (computed from rows, with its before/after pair).
  const mr = path.match(/^\/api\/replay\/([\w-]+)$/);
  if (mr && req.method === 'GET') {
    const t0 = Date.now();
    const r = await getRace(mr[1]);
    if (!r) return json({ error: 'not found' }, 404);
    const [graph, pair] = await Promise.all([getGraph(r.race.site_id), getPair(r.race)]);
    const other = pair ? await getRace(pair.id) : null;
    const task = tasks[r.race.task_id];
    const report = buildReport(r, other ? [other] : [], { pages: graph.nodes, prices, gold: task?.gold_urls ?? null, task: task ?? null });
    // Track record: every recorded run of this task on these docs (both versions), not only the two races shown.
    report.record = await getRecord([r.race.site_id, ...(other ? [other.race.site_id] : [])], r.race.task_id);
    const models = Object.fromEntries(r.ants.map((a) => [a.model, prices.models[a.model] ?? null]));
    const done = r.race.status === 'done';
    return Response.json({ ...r, graph, pair, report, prices: { source: prices.source, fetched: prices.fetched, credits_per_usd: prices.credits_per_usd, credits_source: prices.credits_source, models }, served: { from: 'netlify-database', ms: Date.now() - t0, at: new Date().toISOString() } }, {
      headers: done
        ? { 'cache-control': 'public, max-age=0, must-revalidate', 'netlify-cdn-cache-control': 'public, s-maxage=300, stale-while-revalidate=86400' }
        : { 'cache-control': 'no-store' },
    });
  }

  if (path === '/api/replays' && req.method === 'GET') {
    return Response.json({ races: await listRaces() }, { headers: { 'cache-control': 'public, max-age=0, must-revalidate', 'netlify-cdn-cache-control': 'public, s-maxage=60, stale-while-revalidate=600' } });
  }

  // ---- admin (token-gated; used by the Day-0 tests and seeding) ----
  if (path.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json({ error: 'forbidden' }, 403);
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

    if (path === '/api/admin/ingest') {
      const parent = body.parent_slug ? await getSite(body.parent_slug) : null;
      const r = await ingestSite({ slug: body.slug, root_url: body.root_url, parent_id: parent?.id ?? null, crawl: body.crawl, llms_txt: !!body.llms_txt, note: body.note ?? null });
      return json({ ok: true, site: r.site.slug, id: r.site.id, pages: r.pages, edges: r.edges, orphans: r.orphans });
    }

    if (path === '/api/admin/fix-llms') {
      const site = await getSite(body.slug);
      if (!site) return json({ error: 'no such site' }, 404);
      const pages = await sql`SELECT * FROM pages WHERE site_id = ${site.id} ORDER BY id`;
      const edges = await sql`SELECT * FROM edges WHERE site_id = ${site.id}`;
      const copy = buildLlmsTxtCopy(site, pages, edges);
      const r = await ingestSite({ slug: `${site.slug}+llms`, root_url: site.root_url, parent_id: site.id, crawl: { pages: copy.pages }, llms_txt: true, note: 'fix copy: generated llms.txt + Markdown twins' });
      await sql`INSERT INTO fixes (site_id, kind, payload) VALUES (${r.site.id}, 'llms_txt', ${JSON.stringify({ parent: site.slug, llms_txt: copy.llms })})`;
      return json({ ok: true, site: r.site.slug, pages: r.pages, llms: copy.llms });
    }

    if (path === '/api/admin/rename-site') {
      // Freezes a crawl under a new slug (e.g. the Day-0 10-page fixture → 'acme-day0') with its races attached.
      if (!body.from || !body.to || await getSite(body.to)) return json({ error: 'need from/to, and to must be free' }, 400);
      return json({ ok: true, renamed: await renameSite(body.from, body.to, body.note ?? null) });
    }

    if (path === '/api/admin/search') {
      const site = await getSite(body.slug);
      return json({ hits: site ? await store.search(site, body.q || '') : [] });
    }

    if (path === '/api/admin/run') {
      const site = await getSite(body.site);
      const task = tasks[body.task] ? { id: body.task, ...tasks[body.task] } : null;
      if (!site || !task) return json({ error: 'unknown site or task' }, 400);
      // Default lineup = the three tiers in data/tiers.json; a test may pass its own ants (max 5).
      const ants = (body.ants?.length ? body.ants : tiers.ants).slice(0, 5);
      const maxSteps = Math.min(Number(body.maxSteps) || tiers.max_steps, MAX_STEPS);
      // Stream NDJSON; the race keeps going in the background if the client drops (waitUntil).
      const enc = new TextEncoder();
      let ctrl;
      const stream = new ReadableStream({ start(c) { ctrl = c; } });
      const emit = (msg) => {
        if (msg.race || msg.id) broadcast(msg.race || msg.id, msg);
        try { ctrl.enqueue(enc.encode(JSON.stringify(msg) + '\n')); } catch { /* client gone */ }
      };
      const p = runRace({ site, task, ants, maxSteps, mode: body.mode || 'test', note: body.note, usdCap: Number(body.usdCap) || 0.05 }, emit)
        .catch((e) => emit({ type: 'error', error: String(e.message || e).slice(0, 300) }))
        .finally(() => { try { ctrl.close(); } catch { /* closed */ } });
      context?.waitUntil?.(p);
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
    }
    return json({ error: 'unknown admin route' }, 404);
  }

  return json({ error: 'not found' }, 404);
}

export const config = { path: ['/api/*', '/ws'] };
