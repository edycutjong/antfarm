// Headless race: run the three tiers (data/tiers.json) on a crawled site through the deployed Server, stream progress,
// then read the race back from Netlify Database and write an evidence file with per-model tokens and estimated cost.
// usage: node scripts/race.mjs <site> <task> <apiBase> [--out evidence/race-YYYY-MM-DD.json] [--note "..."] [--mode test|seed]
//        node scripts/race.mjs --export <raceId> <apiBase> [--out file]      (no model calls: export a stored race)
//        --caps 0.005,0.01,0.059  per-ant safety caps in est. USD for the three tiers (a capped run is reported 'capped')
// Spends AI Gateway credits unless --export. The admin token is read from ~/.config/antfarm/admin-token (never this repo).
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import prices from '../data/prices.json' with { type: 'json' };
import tiers from '../data/tiers.json' with { type: 'json' };

const args = process.argv.slice(2);
const FLAGS = new Set(['--out', '--note', '--mode', '--export', '--caps']);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const pos = args.filter((a, i) => !a.startsWith('--') && !FLAGS.has(args[i - 1]));

export function summarize(r) {
  const usd = r.ants.reduce((s, a) => s + Number(a.est_usd), 0);
  return {
    what: `Headless race read back from Netlify Database (GET /api/race/:id). Every model call went through Netlify AI Gateway from Netlify Server. Tokens are provider-reported; est_usd = tokens x list price (data/prices.json, ${prices.source}); credits = est_usd x ${prices.credits_per_usd} (${prices.credits_source}). Grading = gold facts in the final answer (data/tasks.json); the model's own claim never counts.`,
    race: r.race, ants: r.ants, steps: r.steps,
    totals: {
      steps: r.steps.length,
      in_tokens: r.ants.reduce((s, a) => s + a.in_tokens, 0),
      out_tokens: r.ants.reduce((s, a) => s + a.out_tokens, 0),
      est_usd: +usd.toFixed(6),
      est_credits: +(usd * prices.credits_per_usd).toFixed(4),
    },
    per_model: r.ants.map(({ ant, provider, model, outcome, steps, in_tokens, out_tokens, est_usd }) => ({ ant, provider, model, outcome, steps, in_tokens, out_tokens, est_usd })),
  };
}

// Same trio as data/tiers.json; only the per-ant safety caps change when --caps is given.
function capped() {
  const caps = opt('--caps', null)?.split(',').map(Number);
  if (!caps) return undefined;
  if (caps.length !== tiers.ants.length || caps.some((c) => !(c > 0))) throw new Error('--caps needs one positive number per tier');
  return tiers.ants.map((a, i) => ({ ...a, usd_cap: caps[i] }));
}

async function runLive(site, task, apiBase) {
  const token = readFileSync(`${homedir()}/.config/antfarm/admin-token`, 'utf8').trim();
  const res = await fetch(new URL('/api/admin/run', apiBase), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ site, task, mode: opt('--mode', 'test'), note: opt('--note', null), ants: capped() }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const dec = new TextDecoder();
  let buf = '';
  let raceId = null;
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (m.type === 'race') { raceId = m.id; console.error(`race ${m.id}: ${m.ants.map((a) => `${a.ant}=${a.model}`).join(' ')}`); }
      else if (m.type === 'step') console.error(`  ${m.ant} #${m.n} ${m.tool} ${String(m.arg).replace(/^https?:\/\/[^/]+/, '')} → ${m.result_kind}`);
      else if (m.type === 'ant') console.error(`${m.ant} ${m.model}: ${m.outcome} in ${m.steps} steps, ${m.in_tokens}+${m.out_tokens} tokens, ~$${m.est_usd}`);
      else if (m.type === 'error') throw new Error(`race error: ${m.error}`);
    }
  }
  return raceId;
}

async function main() {
  let raceId, apiBase;
  if (args.includes('--export')) {
    raceId = opt('--export');
    apiBase = pos.at(-1);
  } else {
    const [site, task, base] = pos;
    if (!site || !task || !base) { console.error('usage: race.mjs <site> <task> <apiBase> [--out f] | --export <raceId> <apiBase>'); process.exit(2); }
    apiBase = base;
    raceId = await runLive(site, task, apiBase);
  }
  const r = await (await fetch(new URL(`/api/race/${raceId}`, apiBase))).json();
  if (r.race?.status !== 'done') { console.error('race not done:', r.race?.status ?? r.error); process.exit(1); }
  const out = summarize(r);
  console.log(JSON.stringify({ race: raceId, totals: out.totals, per_model: out.per_model }));
  const file = opt('--out', null);
  if (file) writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
