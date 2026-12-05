// Data plane against a real, throwaway Postgres: the production migration, a real HTTP crawl of the Acme Cloud
// fixture, Postgres full-text search as the ants' search engine, the four traps as the ants see them, and race
// persistence. Skipped (not faked) when no local Postgres binaries are installed.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
const hasPg = spawnSync('initdb', ['--version']).status === 0 && spawnSync('pg_ctl', ['--version']).status === 0;
const opts = { skip: hasPg ? false : 'no local Postgres (initdb/pg_ctl) on PATH' };

const script = [];
mock.module('@netlify/server', { namedExports: { upgradeWebSocket: () => { throw new Error('no sockets in tests'); }, getWebSockets: () => [], onShutdown: () => {} } });
mock.module('../src/providers.mjs', { namedExports: { callWithTools: async () => script.shift(), providerOf: () => 'openai' } });

let dir, http, origin, S, crawlResult, site;
const call = (name, args) => ({ provider: 'openai', toolCall: { name, args }, usage: { in: 100, out: 10, cached: 0 }, ms: 1, stop: 'tool_calls' });
const tasks = JSON.parse(readFileSync(join(here, '..', 'data', 'tasks.json'), 'utf8'));
const task = { id: 'acme-custom-domain', ...tasks['acme-custom-domain'] };

before(async () => {
  if (!hasPg) return;
  dir = mkdtempSync(join(tmpdir(), 'antfarm-pg-'));
  execFileSync('initdb', ['-D', join(dir, 'data'), '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'], { stdio: 'ignore' });
  const port = 55000 + Math.floor(Math.random() * 5000);
  execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-o', `-p ${port} -k ${dir} -c listen_addresses=''`, '-w', 'start'], { stdio: 'ignore' });
  process.env.NETLIFY_DB_URL = `postgres://postgres@localhost:${port}/postgres?host=${encodeURIComponent(dir)}`;
  delete process.env.ANTFARM_PREVIEW_DB_URL;
  S = await import('../src/store-pg.mjs');
  await S.pool().query(readFileSync(join(here, '..', 'netlify', 'database', 'migrations', '0001_init.sql'), 'utf8'));

  // Serve public/ the way Netlify does (pretty URLs: /acme/cli → cli.html, /acme/networking/ → index.html).
  http = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const tries = p.endsWith('/') ? [p + 'index.html'] : [p, p + '.html', p + '/index.html'];
    const file = tries.map((t) => join(pub, t)).find((f) => f.startsWith(pub) && existsSync(f) && !f.endsWith('/'));
    if (!file) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<title>Not found</title><main>Page not found</main>'); }
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.xml') ? 'application/xml' : file.endsWith('.css') ? 'text/css' : 'text/plain';
    res.writeHead(200, { 'content-type': type });
    res.end(readFileSync(file));
  }).listen(0);
  await new Promise((r) => http.once('listening', r));
  origin = `http://localhost:${http.address().port}`;
  const { crawl } = await import('../src/crawl.mjs');
  crawlResult = await crawl({ start: `${origin}/acme/`, prefix: `${origin}/acme/`, sitemap: `${origin}/acme/sitemap.xml`, max: 150, rps: 200 });
  const r = await S.ingestSite({ slug: 'acme', root_url: `${origin}/acme/`, crawl: crawlResult });
  site = r.site;
});

after(async () => {
  if (!hasPg) return;
  http?.close();
  await S?.pool().end().catch(() => {});
  try { execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop'], { stdio: 'ignore' }); } catch { /* already down */ }
  rmSync(dir, { recursive: true, force: true });
});

test('crawl stores the 25 fixture pages, the dead-link target as a 404 row, and no non-HTML "pages"', opts, async () => {
  const ok = crawlResult.pages.filter((p) => p.status === 200);
  assert.equal(ok.length, 25);
  assert.deepEqual(crawlResult.pages.filter((p) => p.status === 404).map((p) => new URL(p.url).pathname), ['/acme/networking/dns-records']);
  assert.equal(crawlResult.pages.some((p) => /\.(xml|css|js|txt)$/.test(p.url)), false);
  const [{ n }] = await S.sql`SELECT count(*)::int AS n FROM pages WHERE site_id = ${site.id}`;
  assert.equal(n, 26);
});

test('the four traps are in the graph: JS-only, orphan, nav loop, dead link', opts, async () => {
  const [js] = await S.sql`SELECT words_nojs FROM pages WHERE site_id = ${site.id} AND path = '/acme/networking/custom-domains'`;
  assert.equal(js.words_nojs, 0);
  const orphans = await S.sql`SELECT path FROM pages WHERE site_id = ${site.id} AND orphan AND status = 200`;
  assert.deepEqual(orphans.map((o) => o.path), ['/acme/guides/custom-domains-v1']);
  const loop = await S.sql`
    SELECT a.path AS a, b.path AS b FROM edges e1 JOIN edges e2 ON e1.dst_id = e2.src_id AND e2.dst_id = e1.src_id
    JOIN pages a ON a.id = e1.src_id JOIN pages b ON b.id = e1.dst_id
    WHERE e1.site_id = ${site.id} AND a.path = '/acme/networking/troubleshooting'`;
  // each defers to the other for the details (nav links between section pages are mutual too, so check inclusion)
  assert.ok(loop.map((l) => l.b).includes('/acme/networking/domain-faq'));
  const dead = await S.sql`SELECT p.path FROM edges e JOIN pages s ON s.id = e.src_id JOIN pages p ON p.id = e.dst_id
                           WHERE e.site_id = ${site.id} AND p.status = 404`;
  assert.deepEqual([...new Set(dead.map((d) => d.path))], ['/acme/networking/dns-records']);
});

test('Postgres full-text search is the ants\' search engine: hits, ranking, fallback, no hits', opts, async () => {
  const hits = await S.store.search(site, 'force HTTPS');
  assert.ok(hits.length > 0 && hits.length <= 5);
  assert.ok(hits.some((h) => h.path === '/acme/networking/tls'));
  assert.ok(hits.every((h) => typeof h.snippet === 'string'));
  // a long natural-language query falls back to any-term matching instead of returning nothing
  const fallback = await S.store.search(site, 'how do I make my zebra domain redirect visitors to https');
  assert.ok(fallback.length > 0);
  // the JS-only page has no searchable body text (only its title), so the stale orphan outranks it on body terms
  const cname = await S.store.search(site, 'CNAME target');
  assert.ok(cname.some((h) => h.path === '/acme/guides/custom-domains-v1'));
  assert.deepEqual(await S.store.search(site, 'xylophonequartz'), []);
});

test('open() resolves every URL form; links() lists edges with anchors', opts, async () => {
  for (const u of ['/acme/networking/tls', '/acme/networking/tls.html', `${origin}/acme/networking/tls`, 'networking/tls']) {
    const p = await S.store.open(site, u);
    assert.equal(p?.path, '/acme/networking/tls', u);
  }
  assert.equal(await S.store.open(site, '/acme/nope'), null);
  const tls = await S.store.open(site, '/acme/networking/tls');
  const links = await S.store.links(tls);
  assert.ok(links.some((l) => l.anchor === 'Custom domains'));
});

test('a scripted ant over the real store meets the dead link, the JS-only page and the nav loop', opts, async () => {
  const { runAnt } = await import('../src/ant.mjs');
  script.push(
    call('open', { url: '/acme/migrate-v2' }),
    call('follow', { link: 'DNS records reference' }),
    call('open', { url: '/acme/networking/custom-domains' }),
    call('open', { url: '/acme/networking/troubleshooting' }),
    call('follow', { link: 'Domain FAQ' }),
    call('follow', { link: 'Troubleshooting domains' }),
    call('follow', { link: 'Domain FAQ' }),
    call('follow', { link: 'Troubleshooting domains' }),
    call('answer', { text: 'acme domains add www.example.com --force-https, then a CNAME to ingress.acme-cloud.example', cited_url: '/acme/changelog' }),
  );
  const steps = [];
  const r = await runAnt({ store: S.store, site, task, ant: 'cheap', model: 'gpt-5-nano', onStep: (s) => steps.push(s) });
  assert.deepEqual(steps.map((s) => s.result_kind), ['ok', 'dead_link', 'empty_js', 'ok', 'ok', 'ok', 'ok', 'loop', 'answer']);
  assert.equal(r.outcome, 'solved');
  assert.match(r.grade_reason, /a gold page/);
});

test('a race persists: ant row first (model id), every step with tokens, final row; getRace returns it', opts, async () => {
  const id = 'test-race-1';
  await S.saveRace({ id, site_id: site.id, task_id: task.id, task: task.prompt, mode: 'test' });
  await S.startAnt(id, { ant: 'top', model: 'claude-sonnet-5-5', provider: 'anthropic' });
  await S.saveStep(id, 'top', { n: 1, tool: 'search', arg: 'domain', result_kind: 'ok', in_tokens: 1500, out_tokens: 140, ms: 900 });
  let g = await S.getRace(id);
  assert.equal(g.ants[0].model, 'claude-sonnet-5-5'); // model id is known while the race is still running
  assert.equal(g.ants[0].outcome, null);
  await S.saveAnt(id, { ant: 'top', provider: 'anthropic', model: 'claude-sonnet-5-5', outcome: 'wrong', steps: 1, in_tokens: 1500, out_tokens: 140, cached_tokens: 0, est_usd: 0.0044, answer: 'x', cited_url: '', grade_reason: 'missing' });
  await S.finishRace(id);
  g = await S.getRace(id);
  assert.equal(g.race.status, 'done');
  assert.equal(g.ants.length, 1);
  assert.equal(g.ants[0].outcome, 'wrong');
  assert.equal(g.steps[0].in_tokens, 1500);
  assert.equal(g.race.site_slug, 'acme');
});

test('renameSite freezes a crawl under a new slug, fix copies included, races still attached', opts, async () => {
  await S.ingestSite({ slug: 'acme+llms', root_url: `${origin}/acme/`, parent_id: site.id, crawl: { pages: [] } });
  const renamed = await S.renameSite('acme', 'acme-day0', 'frozen');
  assert.deepEqual(renamed.sort(), ['acme-day0', 'acme-day0+llms']);
  assert.equal((await S.getRace('test-race-1')).race.site_slug, 'acme-day0');
  assert.equal(await S.getSite('acme'), null);
  await S.renameSite('acme-day0', 'acme');
});

test('ingest resolves links through redirects and query strings (batched insert), so real sites have no phantom dead links', opts, async () => {
  const o = 'https://docs.example';
  const page = (path, links, extra = {}) => ({ url: o + path, path, title: path, status: 200, text: `page ${path} text`, words: 3, links: links.map((h) => ({ href: o + h, anchor: h })), ...extra });
  const crawl = {
    pages: [
      page('/', ['/guide', '/api/?tab=js#x', '/gone']),
      page('/guide/', ['/']),
      page('/api/', ['/guide/']),
      page('/old', [], {}),
      { url: o + '/gone', path: '/gone', title: '', status: 404, text: '', words: 0, links: [] },
    ],
    redirects: [[o + '/guide', o + '/guide/']],
  };
  const r = await S.ingestSite({ slug: 'redirects', root_url: o + '/', crawl });
  assert.equal(r.pages, 5);
  assert.equal(r.edges, 5);
  const edges = await S.sql`SELECT e.dst_url, p.path FROM edges e LEFT JOIN pages p ON p.id = e.dst_id WHERE e.site_id = ${r.site.id} ORDER BY e.dst_url`;
  const m = Object.fromEntries(edges.map((e) => [e.dst_url.replace(o, ''), e.path]));
  assert.equal(m['/guide'], '/guide/'); // via the redirect alias
  assert.equal(m['/api/?tab=js#x'], '/api/'); // query + fragment stripped
  assert.equal(m['/gone'], '/gone'); // a real dead link stays one (its row is the 404)
  const orphans = await S.sql`SELECT path FROM pages WHERE site_id = ${r.site.id} AND orphan`;
  assert.deepEqual(orphans.map((x) => x.path), ['/old']);
});

test('replay data: graph (pages, twins, llms.txt), before/after pairing that skips probes, track record, polling since a time', opts, async () => {
  const base = await S.getSite('acme');
  const pages = await S.sql`SELECT * FROM pages WHERE site_id = ${base.id} ORDER BY id`;
  const edges = await S.sql`SELECT * FROM edges WHERE site_id = ${base.id}`;
  const { buildLlmsTxtCopy } = await import('../src/fixes.mjs');
  const copy = buildLlmsTxtCopy(base, pages, edges);
  const fixed = (await S.ingestSite({ slug: 'acme+fix', root_url: base.root_url, parent_id: base.id, crawl: { pages: copy.pages }, llms_txt: true })).site;

  const g = await S.getGraph(fixed.id);
  assert.ok(g.nodes.some((n) => n.kind === 'llms'));
  const twin = g.nodes.find((n) => n.kind === 'twin' && n.path.endsWith('/networking/tls.md')); // (the JS-only page has no twin here: no JS render in this crawl)
  assert.equal(g.nodes.find((n) => n.id === twin.twin_of).path, '/acme/networking/tls');
  assert.ok(g.edges.length > 0 && g.edges.every(([a, b]) => a !== b));
  // the fix as a file: the stored llms.txt of the copy is served verbatim; a site without one gives null
  const llms = await S.getLlmsTxt('acme+fix');
  assert.equal(llms.text, copy.llms);
  assert.match(llms.path, /\/llms\.txt$/);
  assert.ok(llms.text.split('\n').filter((l) => l.startsWith('- [')).length >= 20, 'one line per page with text');
  assert.equal(await S.getLlmsTxt('acme'), null);

  const run = async (id, siteId, mode, outcome, usd) => {
    await S.saveRace({ id, site_id: siteId, task_id: task.id, task: task.prompt, mode });
    await S.saveStep(id, 'cheap', { n: 1, tool: 'search', arg: 'domain', result_kind: 'ok', in_tokens: 10, out_tokens: 1, ms: 1 });
    await S.saveAnt(id, { ant: 'cheap', provider: 'openai', model: 'gpt-5-nano', outcome, steps: 1, in_tokens: 10, out_tokens: 1, cached_tokens: 0, est_usd: usd, answer: '', cited_url: '', grade_reason: '' });
    await S.finishRace(id);
  };
  await run('pair-after', fixed.id, 'seed', 'solved', 0.001);
  await run('pair-probe', fixed.id, 'probe', 'wrong', 0.002); // newer, but a probe: never the pair
  const before = (await S.getRace('test-race-1')).race;
  assert.deepEqual(await S.getPair(before), { role: 'after', id: 'pair-after' });
  assert.deepEqual(await S.getPair((await S.getRace('pair-after')).race), { role: 'before', id: 'test-race-1' });
  assert.ok(!(await S.listRaces()).some((r) => r.id === 'pair-probe'));

  const rec = await S.getRecord([base.id, fixed.id], task.id);
  const nano = rec.find((r) => r.site === 'acme+fix' && r.model === 'gpt-5-nano');
  assert.deepEqual([nano.runs, nano.solved, nano.probes], [2, 1, 1]); // the probe's failed run still counts in the record
  assert.equal(+nano.est_usd.toFixed(3), 0.003);

  const since = await S.getStepsSince('pair-after', null);
  assert.equal(since.steps.length, 1);
  assert.equal(since.race.status, 'done');
  const later = await S.getStepsSince('pair-after', new Date(Date.now() + 60_000).toISOString());
  assert.equal(later.steps.length, 0);
  assert.equal(await S.getStepsSince('nope', null), null);
});

test('live budget: closed by default, kill switch + caps in the database, atomic reservation, settle to the estimate, live races never pair', opts, async () => {
  const { decide } = await import('../src/live.mjs');
  // 0001 only: ensureLive() creates what migration 0002 creates (same DDL), then 0002 itself is a harmless no-op.
  await S.ensureLive();
  await S.pool().query(readFileSync(join(here, '..', 'netlify', 'database', 'migrations', '0002_live.sql'), 'utf8'));
  const gate = (ip) => S.reserveLive({ ipHash: ip, site_slug: 'acme', task_id: task.id, reserve: 0.05, decide });

  let b = await S.getBudget('a');
  assert.equal(b.budget.live_enabled, false);                       // closed until someone flips it
  assert.equal((await gate('a')).reason, 'closed');
  assert.equal((await S.getBudget('a')).budget.est_usd_spent, 0);   // a refusal spends nothing

  await S.setBudget({ live_enabled: true, per_ip_daily: 1, global_daily: 3, est_usd_cap: 0.12 });
  const first = await gate('a');
  assert.equal(first.ok, true);
  assert.equal((await gate('a')).reason, 'per_ip');                  // one per connection per day
  assert.equal((await S.getBudget('a')).budget.est_usd_spent, 0.05); // reserved the worst case
  assert.equal((await S.getBudget('a')).ipUsedToday, 1);
  assert.equal((await S.getBudget('b')).ipUsedToday, 0);

  // two simultaneous visitors, room for one more reservation only (0.05 + 0.05 + 0.05 > 0.12): exactly one gets it
  const both = await Promise.all([gate('c'), gate('d')]);
  assert.equal(both.filter((x) => x.ok).length, 1);
  assert.equal(both.find((x) => !x.ok).reason, 'budget');

  // settle replaces the reservation with the recorded estimate
  await S.settleLive(first.logId, 'live-race-1', 0.012, 0.05);
  const after = await S.getBudget('a');
  assert.ok(Math.abs(after.budget.est_usd_spent - (0.05 + 0.012)) < 1e-9);
  const [row] = await S.sql`SELECT race_id, est_usd::float AS est_usd FROM live_log WHERE id = ${first.logId}`;
  assert.deepEqual([row.race_id, row.est_usd], ['live-race-1', 0.012]);

  // kill switch off again: closed at once, nothing else touched
  await S.setBudget({ live_enabled: false, note: 'Paused.' });
  const closed = await gate('e');
  assert.deepEqual([closed.reason, closed.message], ['closed', 'Paused.']);
  await assert.rejects(S.setBudget({ per_ip_daily: -1 }), /per_ip_daily/);

  // a live race is a recording like any other, but it never becomes a replay's before/after partner
  const f = await S.getSite('acme');
  await S.saveRace({ id: 'live-race-1', site_id: f.id, task_id: task.id, task: task.prompt, mode: 'live' });
  await S.finishRace('live-race-1');
  const pairOf = async (id) => (await S.getPair((await S.getRace(id)).race));
  assert.equal((await pairOf('pair-after')).id, 'test-race-1');   // not the newer live race on the same site and task
  assert.equal((await pairOf('live-race-1')).id, 'pair-after');   // a live race is shown against the seeded recording, never against another live race
  assert.ok((await S.listRaces()).some((r) => r.id === 'live-race-1' && r.mode === 'live'));
});

test('seeding copy: export pages a table verbatim; import refuses a non-empty table and ignores a retried chunk', opts, async () => {
  const rows = await S.exportRows('sites', { slugs: ['acme'], modes: ['seed'], offset: 0, limit: 10 });
  assert.equal(rows.length, 1);
  const pages = await S.exportRows('pages', { slugs: ['acme'], modes: ['seed'], offset: 0, limit: 5 });
  assert.equal(pages.length, 5);
  assert.ok(!('tsv' in pages[0]));                                   // the generated column is never copied
  await assert.rejects(S.importRows('sites', rows, { first: true }), /not empty/);
  assert.equal(await S.importRows('sites', rows, { first: false }), 0);   // same ids again: nothing inserted, nothing overwritten
  assert.equal(await S.importRows('pages', pages, { done: true }), 0);
  await assert.rejects(S.exportRows('users', { slugs: [], modes: [] }), /unknown table/);
});

test('POST /api/live/race end to end on the real handler + Postgres: gate, reservation, three ants, recording, settle to the estimate', opts, async () => {
  process.env.ANTFARM_ADMIN_TOKEN = 'test-token';
  const { default: handler } = await import('../netlify/server/index.mjs');
  const tiers = JSON.parse(readFileSync(join(here, '..', 'data', 'tiers.json'), 'utf8'));
  let pending = null;
  const ctx = { waitUntil: (p) => { pending = p; } };
  const post = (path, body, ip = '203.0.113.7', headers = {}) => handler(new Request(`https://x.example${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': ip, ...headers }, body: JSON.stringify(body) }), ctx);
  const admin = (body) => post('/api/admin/budget', body, '203.0.113.9', { authorization: 'Bearer test-token' });
  const before = await S.getBudget('x');

  assert.equal((await post('/api/live/race', { option: 'acme' })).status, 403);                   // closed by default
  assert.equal((await post('/api/live/race', null)).status, 400);                                  // junk body: a plain 400, no stack
  await admin({ live_enabled: true, per_ip_daily: 1, global_daily: 5, est_usd_cap: 1 });

  // one scripted answer per ant (the mocked provider): two wrong, one with all four facts
  const usage = { in: 1000, out: 100, cached: 0 };
  const ans = (text) => ({ provider: 'openai', toolCall: { name: 'answer', args: { text, cited_url: '/acme/changelog' } }, usage, ms: 1, stop: 'tool_calls' });
  script.length = 0;
  script.push(ans('acme domains add www.example.com --force-https, CNAME ingress.acme-cloud.example'), ans('use --https-redirect'), ans('not sure'));
  const res = await post('/api/live/race', { option: 'acme' });
  assert.equal(res.status, 200);
  const { id, reserved_usd } = await res.json();
  assert.match(id, /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
  assert.ok(reserved_usd > 0.07);
  await pending;

  const r = await S.getRace(id);
  assert.deepEqual([r.race.mode, r.race.status, r.ants.length, r.steps.length], ['live', 'done', 3, 3]);
  assert.deepEqual(r.ants.map((a) => a.ant).sort(), tiers.ants.map((a) => a.ant).sort());
  assert.equal(r.ants.filter((a) => a.outcome === 'solved').length, 1);                           // graded on facts, not on the ant's say-so
  const actual = r.ants.reduce((t, a) => t + Number(a.est_usd), 0);
  assert.ok(actual > 0 && actual < reserved_usd);
  const after = await S.getBudget('x');
  assert.ok(Math.abs((after.budget.est_usd_spent - before.budget.est_usd_spent) - actual) < 1e-7);   // reservation replaced by the recorded estimate
  const [log] = await S.sql`SELECT race_id, est_usd::float AS est_usd, reserved_usd::float AS reserved_usd FROM live_log WHERE race_id = ${id}`;
  assert.ok(Math.abs(log.est_usd - actual) < 1e-7 && log.reserved_usd > actual);

  // the same connection is refused a second race today; another connection is not; nothing else was spent by the refusal
  const again = await post('/api/live/race', { option: 'acme' });
  assert.deepEqual([again.status, (await again.json()).reason], [429, 'per_ip']);
  assert.equal((await S.getBudget('x')).budget.est_usd_spent, after.budget.est_usd_spent);
  assert.ok((await S.listRaces()).some((x) => x.id === id && x.mode === 'live'));
  const poll = await handler(new Request(`https://x.example/api/race/${id}/steps`), ctx);
  assert.equal((await poll.json()).steps.length, 3);
  assert.equal((await handler(new Request('https://x.example/api/race/x/steps?after=garbage'), ctx)).status, 400);
  await admin({ live_enabled: false });
  assert.equal((await post('/api/live/race', { option: 'acme' }, '198.51.100.1')).status, 403);   // the switch closes it again, no deploy
});

test('a live race that cannot start releases its reservation and answers with a plain 500; the error body never carries detail', opts, async () => {
  const { default: handler } = await import('../netlify/server/index.mjs');
  const ctx = { waitUntil: () => {} };
  const call = (path, body, init = {}) => handler(new Request(`https://x.example${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.77', authorization: 'Bearer test-token', ...init.headers }, body: JSON.stringify(body) }), ctx);
  await call('/api/admin/budget', { live_enabled: true, per_ip_daily: 5, global_daily: 50, est_usd_cap: 5 });
  const spent0 = (await S.getBudget('y')).budget.est_usd_spent;
  await S.sql`ALTER TABLE races ADD CONSTRAINT no_live_races CHECK (mode <> 'live') NOT VALID`;   // makes saveRace throw before any race row exists
  try {
    const res = await call('/api/live/race', { option: 'acme' });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.deepEqual(body, { error: 'race failed to start', detail: 'the race could not start' });
    assert.ok(!/constraint|races|SQL|at /.test(JSON.stringify(body)));
  } finally {
    await S.sql`ALTER TABLE races DROP CONSTRAINT no_live_races`;
  }
  assert.ok(Math.abs((await S.getBudget('y')).budget.est_usd_spent - spent0) < 1e-9);          // reservation released: nothing ran, nothing spent
  const [row] = await S.sql`SELECT est_usd::float AS est_usd, race_id FROM live_log ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([row.est_usd, row.race_id], [0, null]);
  // an unexpected error elsewhere (a closed pool is not needed: a bad table) gives the generic body, and an admin can reset the counter
  const adminErr = await call('/api/admin/budget', { per_ip_daily: -1 });
  assert.equal(adminErr.status, 400);
  assert.match((await adminErr.json()).error, /per_ip_daily/);
  await call('/api/admin/budget', { est_usd_spent: 0, live_enabled: false });
  assert.equal((await S.getBudget('y')).budget.est_usd_spent, 0);
});
