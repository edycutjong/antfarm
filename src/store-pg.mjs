// Netlify Database (Postgres) store: the ants' search engine is Postgres full-text search over the crawled pages.
import { getDatabase } from '@netlify/database';

let db;
// Netlify injects NETLIFY_DB_URL everywhere on production. On CLI deploy-preview drafts (Dec 2026, Server in Early Access)
// the Server runtime does not get it, while Functions do; ANTFARM_PREVIEW_DB_URL (a deploy-preview-scoped secret holding
// the preview branch's connection string) fills that gap. Production never uses it.
const open = () => (process.env.NETLIFY_DB_URL || !process.env.ANTFARM_PREVIEW_DB_URL
  ? getDatabase()
  : getDatabase({ connectionString: process.env.ANTFARM_PREVIEW_DB_URL }));
export const sql = (...a) => (db ??= open()).sql(...a);
export const pool = () => (db ??= open()).pool;

export const store = {
  async search(site, q) {
    // websearch semantics first (all terms), then any-term fallback so long natural queries still find pages.
    let rows = await sql`
      SELECT url, path, title, ts_headline('english', text_nojs, q, 'MaxWords=25, MinWords=8, StartSel="", StopSel=""') AS snippet
      FROM pages, websearch_to_tsquery('english', ${q}) q
      WHERE site_id = ${site.id} AND tsv @@ q ORDER BY ts_rank(tsv, q) DESC LIMIT 5`;
    if (!rows.length) {
      rows = await sql`
        WITH lex AS (SELECT string_agg(quote_literal(lexeme), ' | ') AS t FROM unnest(to_tsvector('english', ${q})))
        SELECT url, path, title, ts_headline('english', text_nojs, to_tsquery('english', lex.t), 'MaxWords=25, MinWords=8, StartSel="", StopSel=""') AS snippet
        FROM pages, lex
        WHERE lex.t IS NOT NULL AND site_id = ${site.id} AND tsv @@ to_tsquery('english', lex.t)
        ORDER BY ts_rank(tsv, to_tsquery('english', lex.t)) DESC LIMIT 5`;
    }
    return rows.map((r) => ({ ...r, snippet: (r.snippet || '').replace(/\s+/g, ' ').trim() }));
  },

  async open(site, target) {
    let url;
    try { url = new URL(target, site.root_url).toString(); } catch { return null; }
    const bare = url.replace(/\/index\.html?$/, '/').replace(/\.html?$/, '');
    const candidates = [...new Set([url, bare, bare.endsWith('/') ? bare : bare + '/', bare.replace(/\/$/, '')])];
    const rows = await sql`SELECT id, url, path, title, status, text_nojs, words_nojs FROM pages WHERE site_id = ${site.id} AND url = ANY(${candidates}) LIMIT 1`;
    return rows[0] ?? null;
  },

  async links(page) {
    return sql`SELECT dst_url, dst_id, anchor FROM edges WHERE src_id = ${page.id} ORDER BY dst_url`;
  },
};

export async function getSite(slug) {
  const rows = await sql`SELECT * FROM sites WHERE slug = ${slug}`;
  return rows[0] ?? null;
}

/** Replace a site's crawl with `crawl` ({ pages: [{url,path,title,status,text,words,links,text_js?,words_js?,has_md_twin?}],
 *  redirects?: [[from, to]], robots? }). Pages and edges go in as two batched statements (a 150-page docs crawl has
 *  thousands of links). Links to a redirected URL, or with a query/fragment, resolve to the stored page. */
export async function ingestSite({ slug, root_url, parent_id = null, crawl, llms_txt = false, note = null }) {
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM sites WHERE slug = $1', [slug]);
    const { rows: [site] } = await client.query(
      'INSERT INTO sites (slug, root_url, parent_id, crawled_at, page_count, robots_ok, llms_txt, crawl_note) VALUES ($1,$2,$3,now(),$4,$5,$6,$7) RETURNING *',
      [slug, root_url, parent_id, crawl.pages.length, crawl.robots?.found ?? null, llms_txt, note]);
    const P = crawl.pages;
    const { rows: inserted } = await client.query(
      `INSERT INTO pages (site_id, url, path, title, status, text_nojs, words_nojs, text_js, words_js, has_md_twin)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::text[], $7::int[], $8::text[], $9::int[], $10::bool[])
       ON CONFLICT (site_id, url) DO NOTHING RETURNING id, url`,
      [site.id, P.map((p) => p.url), P.map((p) => p.path), P.map((p) => p.title ?? ''), P.map((p) => p.status), P.map((p) => p.text ?? ''),
        P.map((p) => p.words ?? 0), P.map((p) => p.text_js ?? null), P.map((p) => p.words_js ?? null), P.map((p) => !!p.has_md_twin)]);
    const ids = new Map(inserted.map((r) => [r.url, r.id]));
    const alias = new Map(crawl.redirects ?? []);
    const resolve = (href) => {
      let u = href;
      try { const x = new URL(href); x.hash = ''; x.search = ''; u = x.toString(); } catch { /* keep raw */ }
      for (const c of [href, u, alias.get(href), alias.get(u), u.replace(/index\.html$/, ''), u.endsWith('/') ? u.slice(0, -1) : u + '/']) {
        if (c && ids.has(c)) return ids.get(c);
      }
      return null;
    };
    const src = [], dstUrl = [], dst = [], anchor = [];
    const inbound = new Set();
    for (const p of P) {
      const s = ids.get(p.url);
      if (!s) continue;
      for (const l of p.links ?? []) {
        const d = resolve(l.href);
        if (d && d !== s) inbound.add(d);
        src.push(s); dstUrl.push(l.href); dst.push(d); anchor.push(l.anchor ?? '');
      }
    }
    if (src.length) {
      await client.query(
        `INSERT INTO edges (site_id, src_id, dst_url, dst_id, anchor)
         SELECT $1, * FROM unnest($2::int[], $3::text[], $4::int[], $5::text[]) ON CONFLICT DO NOTHING`,
        [site.id, src, dstUrl, dst, anchor]);
    }
    const rootId = resolve(root_url);
    const orphans = [...ids.values()].filter((id) => id !== rootId && !inbound.has(id));
    if (orphans.length) await client.query('UPDATE pages SET orphan = TRUE WHERE id = ANY($1)', [orphans]);
    await client.query('COMMIT');
    return { site, pages: ids.size, edges: src.length, orphans: orphans.length };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function saveRace(r) {
  await sql`INSERT INTO races (id, site_id, task_id, task, mode, note) VALUES (${r.id}, ${r.site_id}, ${r.task_id}, ${r.task}, ${r.mode}, ${r.note ?? null})`;
}
export async function saveStep(raceId, ant, s) {
  await sql`INSERT INTO steps (race_id, ant, n, tool, arg, page_id, result_kind, note, in_tokens, out_tokens, ms)
            VALUES (${raceId}, ${ant}, ${s.n}, ${s.tool}, ${s.arg ?? ''}, ${s.page_id ?? null}, ${s.result_kind}, ${s.note ?? ''}, ${s.in_tokens ?? 0}, ${s.out_tokens ?? 0}, ${s.ms ?? 0})`;
}

// The ant row is written when the ant starts (model + provider known before step 1), then completed at the end,
// so every persisted step can be joined to its model id even if a race dies half-way.
export async function startAnt(raceId, a) {
  await sql`INSERT INTO ants (race_id, ant, provider, model) VALUES (${raceId}, ${a.ant}, ${a.provider ?? 'unknown'}, ${a.model})
            ON CONFLICT (race_id, ant) DO NOTHING`;
}
export async function saveAnt(raceId, a) {
  await sql`INSERT INTO ants (race_id, ant, provider, model, outcome, steps, in_tokens, out_tokens, cached_tokens, est_usd, answer, cited_url, grade_reason)
            VALUES (${raceId}, ${a.ant}, ${a.provider}, ${a.model}, ${a.outcome}, ${a.steps}, ${a.in_tokens}, ${a.out_tokens}, ${a.cached_tokens}, ${a.est_usd}, ${a.answer}, ${a.cited_url}, ${a.grade_reason})
            ON CONFLICT (race_id, ant) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, outcome = EXCLUDED.outcome,
              steps = EXCLUDED.steps, in_tokens = EXCLUDED.in_tokens, out_tokens = EXCLUDED.out_tokens, cached_tokens = EXCLUDED.cached_tokens,
              est_usd = EXCLUDED.est_usd, answer = EXCLUDED.answer, cited_url = EXCLUDED.cited_url, grade_reason = EXCLUDED.grade_reason`;
}

/** Rename a site (and its fix copies, slug + '+…'), keeping every page, edge and race attached to it. */
export async function renameSite(from, to, note = null) {
  const rows = await sql`UPDATE sites SET slug = ${to} || substr(slug, ${from.length + 1}), crawl_note = coalesce(${note}, crawl_note)
                         WHERE slug = ${from} OR slug LIKE ${from + '+%'} RETURNING slug`;
  return rows.map((r) => r.slug);
}

/** The whole race as stored: race row, ant rows (model, provider, tokens, outcome) and every step. */
export async function getRace(id) {
  const [race] = await sql`SELECT r.*, s.slug AS site_slug, s.root_url, s.page_count AS site_pages, s.robots_ok AS site_robots, s.crawled_at AS site_crawled_at, s.crawl_note AS site_note, s.llms_txt AS site_llms FROM races r JOIN sites s ON s.id = r.site_id WHERE r.id = ${id}`;
  if (!race) return null;
  const ants = await sql`SELECT * FROM ants WHERE race_id = ${id} ORDER BY ant`;
  const steps = await sql`SELECT s.ant, s.n, s.tool, s.arg, s.result_kind, s.note, s.in_tokens, s.out_tokens, s.ms, s.at, p.path
                          FROM steps s LEFT JOIN pages p ON p.id = s.page_id WHERE s.race_id = ${id} ORDER BY s.ant, s.n`;
  return { race, ants, steps };
}
export async function finishRace(id, status = 'done') {
  await sql`UPDATE races SET status = ${status}, finished_at = now() WHERE id = ${id}`;
}

/** The docs graph a race ran on: pages as nodes, distinct internal links as edges. Fix copies add Markdown twins
 *  (kind 'twin', attached to the page they mirror) and llms.txt (kind 'llms'); neither is linked from any page. */
/** The llms.txt page stored for a fix copy (the exact text its re-race could read), or null. */
export async function getLlmsTxt(slug) {
  const [row] = await sql`SELECT p.text_nojs AS text, p.path FROM pages p JOIN sites s ON s.id = p.site_id
    WHERE s.slug = ${slug} AND s.llms_txt AND p.path LIKE '%/llms.txt' AND p.status = 200 ORDER BY length(p.path) DESC, p.id LIMIT 1`;
  return row ?? null;
}

export async function getGraph(siteId) {
  const nodes = await sql`SELECT id, path, title, status, words_nojs, words_js, orphan, has_md_twin FROM pages WHERE site_id = ${siteId} ORDER BY id`;
  const edges = await sql`SELECT DISTINCT src_id, dst_id FROM edges WHERE site_id = ${siteId} AND dst_id IS NOT NULL AND dst_id <> src_id`;
  const byPath = new Map(nodes.map((n) => [n.path.replace(/\/$/, ''), n]));
  for (const n of nodes) {
    if (/\/llms\.txt$/.test(n.path)) n.kind = 'llms';
    else if (/\.md$/.test(n.path)) {
      n.kind = 'twin';
      const of = byPath.get(n.path.replace(/\/index\.md$/, '').replace(/\.md$/, ''));
      n.twin_of = of ? of.id : null;
    } else n.kind = n.status === 200 ? 'page' : 'missing';
  }
  return { nodes, edges: edges.map((e) => [e.src_id, e.dst_id]) };
}

/** Steps persisted after `after` (ISO time), plus the race status and ant rows: the polling path when no socket. */
export async function getStepsSince(id, after) {
  if (after && Number.isNaN(new Date(after).getTime())) throw Object.assign(new Error('after must be an ISO time'), { status: 400, expose: true });
  const [race] = await sql`SELECT id, status, finished_at FROM races WHERE id = ${id}`;
  if (!race) return null;
  const since = after ? new Date(after) : new Date(0);
  const steps = await sql`SELECT s.ant, s.n, s.tool, s.arg, s.result_kind, s.note, s.in_tokens, s.out_tokens, s.ms, s.at, p.path
                          FROM steps s LEFT JOIN pages p ON p.id = s.page_id
                          WHERE s.race_id = ${id} AND s.at >= ${since} ORDER BY s.at, s.ant, s.n`;
  const ants = await sql`SELECT * FROM ants WHERE race_id = ${id} ORDER BY ant`;
  return { race, ants, steps };
}

/** The race this one is compared with: its baseline (same task on the parent site) or its fix re-race (a child site).
 *  Infrastructure probes (mode 'probe', e.g. a one-ant WebSocket check) are never paired or listed. */
export async function getPair(race) {
  const [site] = await sql`SELECT id, parent_id FROM sites WHERE id = ${race.site_id}`;
  if (site?.parent_id) {
    const [r] = await sql`SELECT id FROM races WHERE site_id = ${site.parent_id} AND task_id = ${race.task_id} AND status = 'done' AND mode NOT IN ('probe', 'live') ORDER BY started_at DESC LIMIT 1`;
    return r ? { role: 'before', id: r.id } : null;
  }
  const [r] = await sql`SELECT r.id FROM races r JOIN sites s ON s.id = r.site_id
                        WHERE s.parent_id = ${race.site_id} AND r.task_id = ${race.task_id} AND r.status = 'done' AND r.mode NOT IN ('probe', 'live') ORDER BY r.started_at DESC LIMIT 1`;
  return r ? { role: 'after', id: r.id } : null;
}

/** Summaries of finished races (newest first): what the replay picker lists. */
export async function listRaces(limit = 50) {
  return sql`SELECT r.id, r.task_id, r.mode, r.status, r.started_at, r.finished_at, r.note, s.slug AS site_slug, s.page_count,
                    (SELECT json_agg(json_build_object('ant', a.ant, 'model', a.model, 'provider', a.provider, 'outcome', a.outcome,
                            'steps', a.steps, 'in_tokens', a.in_tokens, 'out_tokens', a.out_tokens, 'est_usd', a.est_usd) ORDER BY a.ant)
                     FROM ants a WHERE a.race_id = r.id) AS ants
             FROM races r JOIN sites s ON s.id = r.site_id
             WHERE r.status = 'done' AND r.mode <> 'probe' ORDER BY r.started_at DESC LIMIT ${limit}`;
}

/** Every recorded run of a task on the given sites (all modes, probes included): runs, solves and est. spend per
 *  site and model. Capped or errored runs are counted separately, never as failures of the model. */
export async function getRecord(siteIds, taskId) {
  return sql`SELECT s.slug AS site, a.model, count(*)::int AS runs,
                    count(*) FILTER (WHERE a.outcome = 'solved')::int AS solved,
                    count(*) FILTER (WHERE a.outcome IN ('capped', 'error'))::int AS stopped,
                    count(*) FILTER (WHERE r.mode = 'probe')::int AS probes,
                    coalesce(sum(a.est_usd), 0)::float AS est_usd
             FROM ants a JOIN races r ON r.id = a.race_id JOIN sites s ON s.id = r.site_id
             WHERE r.site_id = ANY(${siteIds}) AND r.task_id = ${taskId} AND r.status = 'done' AND a.outcome IS NOT NULL
             GROUP BY s.slug, a.model ORDER BY s.slug, a.model`;
}

// ---------------------------------------------------------------------------------------------------------------
// Live-race budget: the kill switch, the daily caps and the demo-budget meter all live in Netlify Database.

/** Idempotent: the same DDL as migrations/0002_live.sql. Netlify applies the migration on a production deploy; this covers
 *  the persistent deploy-preview branch, which migrations do not reach on CLI drafts. */
let liveReady;
export function ensureLive() {
  return (liveReady ??= (async () => {
    const [{ t }] = await sql`SELECT to_regclass('live_log')::text AS t`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'budget' AND column_name IN ('note', 'updated_at')`;
    if (t && n === 2) return;
    await sql`CREATE TABLE IF NOT EXISTS live_log (id SERIAL PRIMARY KEY, day DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date), ip_hash TEXT NOT NULL, site_slug TEXT NOT NULL, task_id TEXT NOT NULL, reserved_usd NUMERIC(12, 8) NOT NULL, race_id TEXT, est_usd NUMERIC(12, 8), at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS live_log_day_idx ON live_log (day, ip_hash)`;
    await sql`ALTER TABLE budget ADD COLUMN IF NOT EXISTS note TEXT`;
    await sql`ALTER TABLE budget ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`;
  })().catch((e) => { liveReady = undefined; throw e; }));
}

const utcDay = () => new Date().toISOString().slice(0, 10);

/** The budget row plus today's live-race counts (all visitors, and this visitor's hash). */
export async function getBudget(ipHash = null) {
  await ensureLive();
  await sql`DELETE FROM live_log WHERE day < ((now() AT TIME ZONE 'utc')::date - 30)`; // the log is kept 30 days
  const [budget] = await sql`SELECT live_enabled, per_ip_daily, global_daily, est_usd_cap::float AS est_usd_cap, est_usd_spent::float AS est_usd_spent, note, updated_at FROM budget WHERE id = 1`;
  const [c] = await sql`SELECT count(*)::int AS used, count(*) FILTER (WHERE ip_hash = ${ipHash ?? ''})::int AS ip_used FROM live_log WHERE day = ${utcDay()}::date`;
  return { budget, usedToday: c.used, ipUsedToday: c.ip_used };
}

/** Flip the kill switch / change caps. Only known fields; returns the new row. */
export async function setBudget(p) {
  await ensureLive();
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const bad = ['per_ip_daily', 'global_daily', 'est_usd_cap', 'est_usd_spent'].find((k) => p[k] !== undefined && !(num(p[k]) >= 0));
  if (bad) throw Object.assign(new Error(`${bad} must be a number ≥ 0`), { status: 400, expose: true });
  await sql`UPDATE budget SET live_enabled = coalesce(${p.live_enabled === undefined ? null : !!p.live_enabled}, live_enabled),
              per_ip_daily = coalesce(${num(p.per_ip_daily)}, per_ip_daily), global_daily = coalesce(${num(p.global_daily)}, global_daily),
              est_usd_cap = coalesce(${num(p.est_usd_cap)}, est_usd_cap), est_usd_spent = coalesce(${num(p.est_usd_spent)}, est_usd_spent), note = CASE WHEN ${p.note !== undefined} THEN ${p.note ?? null} ELSE note END, updated_at = now() WHERE id = 1`;
  return (await getBudget()).budget;
}

/** Atomically check the gate and reserve the worst case of one race, under a row lock on `budget` so two simultaneous
 *  requests cannot both take the last slot. `decide` is the pure rule (src/live.mjs). */
export async function reserveLive({ ipHash, site_slug, task_id, reserve, decide }) {
  await ensureLive();
  await sql`DELETE FROM live_log WHERE day < ((now() AT TIME ZONE 'utc')::date - 30)`; // the log is kept 30 days (outside the transaction: a refused gate rolls back)
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    const { rows: [b] } = await client.query('SELECT live_enabled, per_ip_daily, global_daily, est_usd_cap::float AS est_usd_cap, est_usd_spent::float AS est_usd_spent, note FROM budget WHERE id = 1 FOR UPDATE');
    const { rows: [c] } = await client.query('SELECT count(*)::int AS used, count(*) FILTER (WHERE ip_hash = $1)::int AS ip_used FROM live_log WHERE day = $2::date', [ipHash, utcDay()]);
    const verdict = decide({ budget: b, usedToday: c.used, ipUsedToday: c.ip_used, reserve });
    if (!verdict.ok) { await client.query('ROLLBACK'); return { ...verdict, budget: b, usedToday: c.used, ipUsedToday: c.ip_used }; }
    await client.query('UPDATE budget SET est_usd_spent = est_usd_spent + $1 WHERE id = 1', [reserve]);
    const { rows: [row] } = await client.query('INSERT INTO live_log (day, ip_hash, site_slug, task_id, reserved_usd) VALUES ($1::date,$2,$3,$4,$5) RETURNING id', [utcDay(), ipHash, site_slug, task_id, reserve]);
    await client.query('COMMIT');
    return { ...verdict, logId: row.id };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** After the race: replace the reservation with the estimate computed from the recorded tokens. */
export async function settleLive(logId, raceId, actualUsd, reserve) {
  await sql`UPDATE budget SET est_usd_spent = greatest(0, est_usd_spent - ${reserve} + ${actualUsd}) WHERE id = 1`;
  await sql`UPDATE live_log SET race_id = ${raceId}, est_usd = ${actualUsd} WHERE id = ${logId}`;
}
export async function tagLive(logId, raceId) {
  await sql`UPDATE live_log SET race_id = ${raceId} WHERE id = ${logId}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Seeding: copy recorded rows from one database (the persistent preview branch) to another (production), verbatim.

const COPY = {
  sites: { pk: 'id', where: 'slug = ANY($1)' },
  pages: { pk: 'id', where: 'site_id IN (SELECT id FROM sites WHERE slug = ANY($1))', cols: 'id, site_id, url, path, title, status, text_nojs, text_js, words_nojs, words_js, has_md_twin, orphan' },
  edges: { pk: 'src_id, dst_url', where: 'site_id IN (SELECT id FROM sites WHERE slug = ANY($1))' },
  races: { pk: 'id', where: "site_id IN (SELECT id FROM sites WHERE slug = ANY($1)) AND mode = ANY($2)" },
  ants: { pk: 'race_id, ant', where: "race_id IN (SELECT id FROM races WHERE site_id IN (SELECT id FROM sites WHERE slug = ANY($1)) AND mode = ANY($2))" },
  steps: { pk: 'race_id, ant, n', where: "race_id IN (SELECT id FROM races WHERE site_id IN (SELECT id FROM sites WHERE slug = ANY($1)) AND mode = ANY($2))" },
  fixes: { pk: 'id', where: 'site_id IN (SELECT id FROM sites WHERE slug = ANY($1))' },
};
export const COPY_TABLES = Object.keys(COPY);

export async function exportRows(table, { slugs, modes, offset = 0, limit = 500 }) {
  const t = Object.hasOwn(COPY, table) ? COPY[table] : null;
  if (!t) throw Object.assign(new Error('unknown table'), { status: 400, expose: true });
  if (![offset, limit].every((n) => Number.isInteger(Number(n)) && Number(n) >= 0)) throw Object.assign(new Error('offset and limit must be integers ≥ 0'), { status: 400, expose: true });
  const params = table === 'sites' || table === 'pages' || table === 'edges' || table === 'fixes' ? [slugs] : [slugs, modes];
  const q = `SELECT ${t.cols ?? '*'} FROM ${table} WHERE ${t.where} ORDER BY ${t.pk} LIMIT ${Number(limit)} OFFSET ${Number(offset)}`;
  const { rows } = await pool().query(q, params);
  return rows;
}

/** Insert rows verbatim (ids kept). The first chunk of a table requires the table to be empty; a retried chunk is harmless. */
export async function importRows(table, rows, { first = false, done = false } = {}) {
  const t = Object.hasOwn(COPY, table) ? COPY[table] : null;
  if (!t) throw Object.assign(new Error('unknown table'), { status: 400, expose: true });
  if (first) {
    const { rows: [{ n }] } = await pool().query(`SELECT count(*)::int AS n FROM ${table}`);
    if (n) throw Object.assign(new Error(`${table} is not empty (${n} rows): seeding copies once and never overwrites`), { status: 409, expose: true });
  }
  let inserted = 0;
  if (rows.length) {
    const cols = (t.cols ?? null) ?? (await pool().query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND is_generated = \'NEVER\' ORDER BY ordinal_position', [table])).rows.map((r) => r.column_name).join(', ');
    const res = await pool().query(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(null::${table}, $1::jsonb) ON CONFLICT DO NOTHING`, [JSON.stringify(rows)]);
    inserted = res.rowCount;
  }
  if (done && ['sites', 'pages', 'fixes'].includes(table)) {
    await pool().query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), greatest(1, (SELECT coalesce(max(id), 1) FROM ${table})))`);
  }
  return inserted;
}
