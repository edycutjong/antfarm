// CLI: node scripts/crawl.mjs <startUrl> [prefix] [max] [out.json]
// Writes the crawl (what a plain-HTTP agent sees) as JSON; prints progress to stderr.
import { writeFileSync } from 'node:fs';
import { crawl } from '../src/crawl.mjs';

const [start, prefix = start, max = '150', out] = process.argv.slice(2);
if (!start) { console.error('usage: crawl.mjs <startUrl> [prefix] [max] [out.json]'); process.exit(2); }
const r = await crawl({ start, prefix, max: Number(max), log: (m) => console.error(m) });
const ok = r.pages.filter((p) => p.status >= 200 && p.status < 400);
const summary = {
  start, prefix, pages: r.pages.length, ok: ok.length, elapsedS: +(r.elapsedMs / 1000).toFixed(1), requests: r.requests,
  robotsFound: r.robots.found, robotsBlocked: r.robots.blockedUrls, llmsTxt: r.llmsTxt,
  zeroWordPages: ok.filter((p) => p.words === 0).length, medianWords: ok.map((p) => p.words).sort((a, b) => a - b)[Math.floor(ok.length / 2)] ?? 0,
  statuses: r.pages.reduce((m, p) => ((m[p.status] = (m[p.status] || 0) + 1), m), {}),
  queuedNotFetched: r.queuedNotFetched,
};
console.log(JSON.stringify(summary));
if (out) writeFileSync(out, JSON.stringify({ summary, ...r }, null, 1));
