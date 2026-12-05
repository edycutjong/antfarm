// Exports replays from Netlify Database (through GET /api/replay/:id on a deployed Server) into public/data/, so the
// first paint never waits on a cold Server. The files are byte-for-byte what the API returned; the page labels them
// "snapshot" until the database answers. No model calls, no credits.
// usage: node scripts/snapshot.mjs <apiBase> <defaultRaceId> [otherRaceId ...]   (pairs are followed automatically)
import { writeFileSync, mkdirSync } from 'node:fs';

const [base, ...ids] = process.argv.slice(2);
if (!base || !ids.length) { console.error('usage: node scripts/snapshot.mjs <apiBase> <defaultRaceId> [more ids]'); process.exit(2); }
const out = new URL('../public/data/', import.meta.url);
mkdirSync(new URL('replays/', out), { recursive: true });
const todo = [...ids], done = new Map();
while (todo.length) {
  const id = todo.shift();
  if (done.has(id)) continue;
  const res = await fetch(new URL(`/api/replay/${encodeURIComponent(id)}`, base), { cache: 'no-store' });
  if (!res.ok) throw new Error(`${id}: ${res.status} ${await res.text()}`);
  const d = await res.json();
  if (d.race.status !== 'done') throw new Error(`${id}: race is ${d.race.status}; only finished races are snapshotted`);
  writeFileSync(new URL(`replays/${id}.json`, out), JSON.stringify(d));
  done.set(id, `/data/replays/${id}.json`);
  console.log(`${id}: ${d.race.site_slug}, ${d.steps.length} steps, ${d.graph.nodes.length} nodes, ${d.graph.edges.length} edges, pair ${d.pair ? d.pair.role + ' ' + d.pair.id : 'none'}`);
  if (d.pair) todo.push(d.pair.id);
}
const featured = { default: ids[0], snapshots: Object.fromEntries(done), exported_at: new Date().toISOString(), from: 'GET /api/replay/:id (Netlify Database)' };
writeFileSync(new URL('featured.json', out), JSON.stringify(featured, null, 1) + '\n');
console.log('featured.json →', featured.default, Object.keys(featured.snapshots).length, 'snapshots');
