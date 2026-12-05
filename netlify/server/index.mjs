// Ant Farm server (Netlify Server, plain handler — no framework adapter).
// Runs races (long loops are fine here: 30-minute requests, background work via waitUntil) and pushes every step
// over WebSocket to whoever watches the race. Every step is also in Netlify Database, so polling/replay never depend on the socket.
import { upgradeWebSocket, getWebSockets, onShutdown } from '@netlify/server';
import { timingSafeEqual, randomBytes, createHmac } from 'node:crypto';
import { runAnt, MAX_STEPS } from '../../src/ant.mjs';
import { providerOf } from '../../src/providers.mjs';
import { store, sql, getSite, ingestSite, saveRace, saveStep, startAnt, saveAnt, finishRace, renameSite, getRace, getGraph, getStepsSince, getPair, listRaces, getRecord, getLlmsTxt,
  getBudget, setBudget, reserveLive, settleLive, exportRows, importRows } from '../../src/store-pg.mjs';
import { decide, findOption, LIVE_OPTIONS, liveCaps, capsSumUsd, RESERVE_MARGIN, worstCaseUsd, usdToCredits } from '../../src/live.mjs';
import { buildReport } from '../../src/report.mjs';
import prices from '../../data/prices.json' with { type: 'json' };
import tiers from '../../data/tiers.json' with { type: 'json' };
import { buildLlmsTxtCopy } from '../../src/fixes.mjs';
import { estimateCredits, hasPrice } from '../../src/cost.mjs';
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

// The visitor's address is never stored: only a keyed hash (HMAC), used to count live races per connection per UTC day.
// Only the address Netlify itself sets is trusted (x-forwarded-for is client-controlled); without it every visitor shares one bucket.
// The key is derived from a server secret; with no secret the key is random per instance, so hashes cannot be looked up later.
const instanceKey = randomBytes(16);
const visitorKey = process.env.ANTFARM_ADMIN_TOKEN ? createHmac('sha256', 'antfarm-visitor-v1').update(process.env.ANTFARM_ADMIN_TOKEN).digest() : instanceKey;
function visitorHash(req) {
  const ip = req.headers.get('x-nf-client-connection-ip') || 'unknown';
  return createHmac('sha256', visitorKey).update(ip).digest('hex').slice(0, 24);
}

async function budgetView(req) {
  const { budget, usedToday, ipUsedToday } = await getBudget(visitorHash(req));
  const reserve = worstCaseUsd();
  const verdict = decide({ budget, usedToday, ipUsedToday, reserve });
  const have = new Map((await sql`SELECT slug, page_count, crawled_at FROM sites WHERE slug = ANY(${LIVE_OPTIONS.map((o) => o.site)})`).map((r) => [r.slug, r]));
  return {
    open: verdict.ok, reason: verdict.reason, message: verdict.message,
    live_enabled: budget.live_enabled, per_ip_daily: budget.per_ip_daily, global_daily: budget.global_daily,
    est_usd_cap: budget.est_usd_cap, est_usd_spent: budget.est_usd_spent,
    races_left: Math.max(0, Math.floor((budget.est_usd_cap - budget.est_usd_spent + 1e-9) / reserve)),
    est_credits_cap: +usdToCredits(budget.est_usd_cap).toFixed(2), est_credits_spent: +usdToCredits(budget.est_usd_spent).toFixed(2),
    used_today: usedToday, ip_used_today: ipUsedToday, worst_case_usd: +reserve.toFixed(4), ant_caps_usd: liveCaps(),
    reserve_margin: RESERVE_MARGIN, caps_sum_usd: +capsSumUsd().toFixed(4),
    resets: '00:00 UTC', options: LIVE_OPTIONS.filter((o) => have.has(o.site)).map(({ id, label, site, task }) => ({ id, label: label.replace('{pages}', have.get(site)?.page_count ?? '?').replace('{date}', have.get(site)?.crawled_at ? new Date(have.get(site).crawled_at).toISOString().slice(0, 10) : '?'), site, task })),
  };
}

function broadcast(raceId, msg) {
  const set = watchers.get(raceId);
  if (!set) return;
  const data = JSON.stringify(msg);
  for (const s of set) { try { s.send(data); } catch { /* closed */ } }
}

const MAX_SOCKETS = 200, MAX_PER_RACE = 50;
function wsHandler(req, url) {
  // Day-0 T5 hold test (capped at 20 s): admin only, so a visitor cannot hold sockets open with it.
  const t5 = isAdmin(req) ? Math.min(Number(url.searchParams.get('t5') || 0) || 0, 20) : 0;
  const race = url.searchParams.get('race');
  if (race && !/^[\w-]{1,64}$/.test(race)) return json({ error: 'bad race id' }, 400);
  if ([...getWebSockets()].length >= MAX_SOCKETS || (race && (watchers.get(race)?.size ?? 0) >= MAX_PER_RACE)) return json({ error: 'too many open sockets; poll /api/race/:id/steps instead' }, 503);
  const { socket, response } = upgradeWebSocket(req);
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
    socket.addEventListener('close', () => { const set = watchers.get(race); set?.delete(socket); if (set && !set.size) watchers.delete(race); });
    socket.send(JSON.stringify({ type: 'hello', race }));
  } else {
    socket.close(1008, 'pass ?race=<id>');
  }
  return response;
}

async function runRace({ site, task, ants, maxSteps, mode, note, usdCap, onId }, emit) {
  // An unpriced model would read as $0: free in the report and never stopped by a cost cap. Refuse before any call.
  const unpriced = ants.filter((a) => !hasPrice(a.model)).map((a) => a.model);
  if (unpriced.length) throw new Error(`no list price for ${unpriced.join(', ')}; the race does not start`);
  const id = `${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`;
  await saveRace({ id, site_id: site.id, task_id: task.id, task: task.prompt, mode, note });
  onId?.(id);
  try {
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
  } catch (e) {
    await finishRace(id, 'error').catch(() => {});
    throw e;
  }
}

export default async function handler(req, context) {
  try {
    return await route(req, context);
  } catch (e) {
    console.error('antfarm server error', req.method, new URL(req.url).pathname, e); // the detail stays in the server log; visitors get no stack, path or SQL
    return json({ error: e.expose && e.status < 500 ? String(e.message).slice(0, 160) : 'internal error' }, e.expose && e.status < 500 ? e.status : 500);
  }
}

async function route(req, context) {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === '/ws') {
    if ((req.headers.get('upgrade') || '').toLowerCase() === 'websocket') return wsHandler(req, url);
    // Not an upgrade: say so plainly (clients fall back to polling /api/race/:id/steps).
    return json({ error: 'WebSocket upgrade required', upgrade: req.headers.get('upgrade'), connection: req.headers.get('connection'), key: !!req.headers.get('sec-websocket-key') }, 426);
  }

  if (path === '/api/health') {
    let db = null;
    try { db = (await sql`SELECT count(*)::int AS sites FROM sites`)[0]; } catch (e) { console.error('health: database check failed', e); db = { error: 'database unreachable' }; }
    return json({
      ok: true, build: buildInfo.builtAt, startedAt, uptimeS: Math.round((Date.now() - startedAt) / 1000), node: process.version,
      gatewayEnv: { openai: !!process.env.OPENAI_BASE_URL, anthropic: !!process.env.ANTHROPIC_BASE_URL, gemini: !!process.env.GOOGLE_GEMINI_BASE_URL, netlify: !!process.env.NETLIFY_AI_GATEWAY_URL },
      visitorHeader: !!req.headers.get('x-nf-client-connection-ip'),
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

  // The fix as a file: the llms.txt stored in the Acme Cloud fix copy (generated from Acme's own test pages). Acme only:
  // a copy of another docs site would republish that site's text, which this app never serves.
  if (path === '/api/fix/acme/llms.txt' && req.method === 'GET') {
    const r = await getLlmsTxt('acme+llms');
    if (!r?.text) return json({ error: 'not found' }, 404);
    return new Response(r.text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-antfarm-page': r.path, 'cache-control': 'public, max-age=0, must-revalidate', 'netlify-cdn-cache-control': 'public, s-maxage=300, stale-while-revalidate=86400' } });
  }

  if (path === '/api/replays' && req.method === 'GET') {
    return Response.json({ races: (await listRaces()).map(({ note, ...r }) => (r.mode === 'live' ? { ...r, note } : r)) }, { headers: { 'cache-control': 'public, max-age=0, must-revalidate', 'netlify-cdn-cache-control': 'public, s-maxage=60, stale-while-revalidate=600' } });
  }

  // The demo-budget meter: open/closed with the reason, the caps, and what has been spent (estimated).
  if (path === '/api/budget' && req.method === 'GET') {
    try { return json(await budgetView(req)); } catch (e) { console.error('budget unavailable', e); return json({ error: 'budget unavailable' }, 503); }
  }

  // Start a live race on a stored site with its preset task. The gate (kill switch, daily caps, demo budget) is checked and the
  // worst case reserved atomically in the database; a closed gate answers with the plain reason and spends nothing.
  if (path === '/api/live/race' && req.method === 'POST') {
    const origin = req.headers.get('origin');
    let originHost = null;
    try { originHost = origin ? new URL(origin).host : null; } catch { originHost = 'invalid'; }
    if (origin && originHost !== url.host) return json({ error: 'cross-origin request refused' }, 403);
    let body = await req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    const opt = findOption(body.option);
    const site = opt ? await getSite(opt.site) : null;
    const task = opt && tasks[opt.task] ? { id: opt.task, ...tasks[opt.task] } : null;
    if (!opt || !site || !task) return json({ error: 'unknown option', options: LIVE_OPTIONS.map((o) => o.id) }, 400);
    const reserve = worstCaseUsd();
    const g = await reserveLive({ ipHash: visitorHash(req), site_slug: opt.site, task_id: opt.task, reserve, decide });
    if (!g.ok) return json({ error: 'closed', reason: g.reason, message: g.message }, g.reason === 'closed' ? 403 : 429);
    let gotId, started = false;
    const idP = new Promise((res) => { gotId = res; });
    const ants = tiers.ants.map((a) => ({ ...a, usd_cap: a.live_usd_cap ?? a.usd_cap }));
    const p = runRace({ site, task, ants, maxSteps: tiers.max_steps, mode: 'live', note: 'live race started from the public page', usdCap: 0.05, onId: (rid) => { started = true; gotId(rid); } }, (msg) => { if (msg.race || msg.id) broadcast(msg.race || msg.id, msg); })
      .then((sum) => settleLive(g.logId, sum.race, sum.est_usd, reserve))
      .catch(async (e) => {
        console.error('live race failed', e);
        if (!started) await settleLive(g.logId, null, 0, reserve).catch(() => {}); // nothing ran: release the reservation. After a start it stays (conservative).
        gotId({ error: 'the race could not start' });
      })
    context?.waitUntil?.(p);
    const id = await idP;
    return typeof id === 'string' ? json({ id, option: opt.id, reserved_usd: +reserve.toFixed(4) }) : json({ error: 'race failed to start', detail: id.error }, 500);
  }

  // ---- admin (token-gated; used by the Day-0 tests and seeding) ----
  if (path.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json({ error: 'forbidden' }, 403);
    let body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};

    // Kill switch and caps: flip in the database, no deploy. {live_enabled, per_ip_daily, global_daily, est_usd_cap, note}
    if (path === '/api/admin/budget') {
      try { return json({ ok: true, budget: req.method === 'POST' ? await setBudget(body) : (await getBudget()).budget }); } catch (e) { return json({ error: e.expose ? String(e.message) : 'internal error' }, e.expose ? e.status : 500); }
    }

    // Seeding: copy recorded rows between databases, verbatim. GET exports a page of one table; POST imports a chunk.
    if (path === '/api/admin/export' && req.method === 'GET') {
      const q = url.searchParams;
      try {
        return json({ rows: await exportRows(q.get('table'), { slugs: (q.get('slugs') || '').split(',').filter(Boolean), modes: (q.get('modes') || 'seed,probe,test').split(','), offset: Number(q.get('offset') || 0), limit: Math.min(Number(q.get('limit') || 500), 2000) }) });
      } catch (e) { return json({ error: String(e.message || e) }, e.status || 500); }
    }
    if (path === '/api/admin/import' && req.method === 'POST') {
      try { return json({ ok: true, table: body.table, inserted: await importRows(body.table, body.rows || [], { first: !!body.first, done: !!body.done }) }); } catch (e) { return json({ error: String(e.message || e) }, e.status || 500); }
    }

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
