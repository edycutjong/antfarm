// Crawl a docs site the way a plain-HTTP agent sees it, measure each page again with JavaScript (headless Chrome),
// and load the result into the Ant Farm database through the token-gated admin endpoint.
// usage: node scripts/ingest.mjs <slug> <startUrl> <apiBase> [--prefix URL] [--sitemap URL] [--max N] [--rps N] [--no-js] [--save crawl.json] [--from crawl.json]
// --save keeps the crawl (with JS word counts) on disk; --from re-posts a saved crawl without fetching anything.
// The admin token is read from ~/.config/antfarm/admin-token (never from this repo).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { crawl, htmlToPage } from '../src/crawl.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [slug, start, apiBase] = args;
if (!slug || !start || !apiBase) { console.error('usage: ingest.mjs <slug> <startUrl> <apiBase> [--prefix] [--sitemap] [--max] [--rps] [--no-js]'); process.exit(2); }
const token = readFileSync(`${homedir()}/.config/antfarm/admin-token`, 'utf8').trim();

const from = opt('--from', null);
const r = from ? JSON.parse(readFileSync(from, 'utf8'))
  : await crawl({ start, prefix: opt('--prefix', start), sitemap: opt('--sitemap', null), max: Number(opt('--max', 150)), rps: Number(opt('--rps', 1)), log: (m) => console.error(m) });
console.error(`${from ? 'loaded' : 'crawled'} ${r.pages.length} pages in ${(r.elapsedMs / 1000).toFixed(1)} s (${r.sitemapUrls ?? 0} from sitemap, ${r.redirects?.length ?? 0} redirects, ${r.skipped?.length ?? 0} non-HTML skipped)`);

if (!from && !args.includes('--no-js')) {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(chrome)) {
    const { default: puppeteer } = await import('puppeteer-core');
    const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
    const tab = await browser.newPage();
    await tab.setUserAgent((await browser.userAgent()) + ' AntFarmBot/0.1');
    for (const p of r.pages.filter((x) => x.status === 200)) {
      await tab.goto(p.url, { waitUntil: 'networkidle0', timeout: 20000 }).catch(() => {});
      const js = htmlToPage(await tab.content(), p.url);
      p.text_js = js.text;
      p.words_js = js.words;
      await new Promise((res) => setTimeout(res, 1000 / Number(opt('--rps', 1))));
    }
    await browser.close();
  }
}

if (opt('--save', null) && !from) writeFileSync(opt('--save'), JSON.stringify(r));
const t0 = Date.now();
const res = await fetch(new URL('/api/admin/ingest', apiBase), {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ slug, root_url: r.pages[0]?.url ?? start, crawl: { pages: r.pages, robots: r.robots, redirects: r.redirects ?? [] }, llms_txt: r.llmsTxt, note: `crawled ${new Date().toISOString()}; robots.txt ${r.robots?.unreachable ? 'unreachable (nothing fetched)' : r.robots?.found ? 'found' : 'not found'}, ${r.robots?.blockedUrls ?? 0} URLs skipped by it; ${r.skipped?.length ?? 0} non-HTML skipped; ${opt('--rps', 1)} request(s) per second; ${r.queuedNotFetched ?? 0} more links found but not fetched (page cap); ${r.redirects?.length ?? 0} redirects followed` }),
});
console.log(res.status, await res.text(), `${Date.now() - t0} ms`);
console.log(JSON.stringify(r.pages.map((p) => ({ path: p.path, status: p.status, words_nojs: p.words, words_js: p.words_js ?? null }))));
