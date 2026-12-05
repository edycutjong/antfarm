// Copy the recorded rows (sites, pages, edges, races, ants, steps, fixes) of the chosen sites from one deployed Server's
// database to another's, verbatim, through the token-gated /api/admin/export and /import. Nothing is re-crawled or re-raced:
// a race that was recorded once is only ever copied. The first chunk of each table must find the target table empty.
// usage: node scripts/seed-copy.mjs <fromBase> <toBase> [--slugs acme,acme+llms,docs.netlify.com] [--modes seed,probe,test] [--dry] [--note-for slug=text]
// The admin token is read from ~/.config/antfarm/admin-token (never from this repo).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [from, to] = args;
if (!from || !to) { console.error('usage: seed-copy.mjs <fromBase> <toBase> [--slugs a,b] [--modes seed,probe,test] [--dry] [--note-for slug=text]'); process.exit(2); }
const slugs = opt('--slugs', 'acme,acme+llms,docs.netlify.com'), modes = opt('--modes', 'seed,probe,test');
const dry = args.includes('--dry');
const [noteSlug, ...noteRest] = (opt('--note-for', '') || '').split('=');
const token = readFileSync(`${homedir()}/.config/antfarm/admin-token`, 'utf8').trim();
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
const TABLES = [['sites', 500], ['pages', 20], ['edges', 2000], ['races', 500], ['ants', 500], ['steps', 500], ['fixes', 500]];

for (const [table, size] of TABLES) {
  let offset = 0, total = 0, first = true;
  for (;;) {
    const u = new URL('/api/admin/export', from);
    Object.entries({ table, slugs, modes, offset, limit: size }).forEach(([k, v]) => u.searchParams.set(k, v));
    const r = await fetch(u, { headers });
    if (!r.ok) throw new Error(`export ${table} @${offset}: ${r.status} ${await r.text()}`);
    let { rows } = await r.json();
    if (table === 'sites' && noteSlug) rows = rows.map((x) => (x.slug === noteSlug ? { ...x, crawl_note: noteRest.join('=') } : x));
    if (!rows.length) break;
    if (!dry) {
      const w = await fetch(new URL('/api/admin/import', to), { method: 'POST', headers, body: JSON.stringify({ table, rows, first, done: rows.length < size }) });
      if (!w.ok) throw new Error(`import ${table} @${offset}: ${w.status} ${await w.text()}`);
    }
    first = false; total += rows.length; offset += rows.length;
    if (rows.length < size) break;
  }
  if (!dry && first) { // empty table in the source: still finish sequences
    await fetch(new URL('/api/admin/import', to), { method: 'POST', headers, body: JSON.stringify({ table, rows: [], done: true }) });
  }
  console.log(`${table}: ${total} rows${dry ? ' (dry run, nothing written)' : ' copied'}`);
}
