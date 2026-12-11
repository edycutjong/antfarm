// E2E smoke: serve the built public/ with no Netlify Server behind it, open it in Chrome,
// and check the page falls back to the stored replay snapshot and renders the recorded race.
// Usage: CHROME_PATH=/path/to/chrome node scripts/e2e.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = new URL('../public/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain', '.md': 'text/markdown', '.webmanifest': 'application/manifest+json' };

const server = createServer(async (req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p.endsWith('/')) p += 'index.html';
  try {
    const body = await readFile(join(ROOT, p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end('not found'); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;

const chrome = process.env.CHROME_PATH
  ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
const errors = [];
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); if (!ok) failed++; };

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  // /api/* 404s here by design (no Server); only uncaught page errors count as failures.
  page.on('pageerror', (e) => errors.push(e.message));
  const resp = await page.goto(url, { waitUntil: 'networkidle0' });
  check('index.html served', resp.status() === 200, String(resp.status()));
  await page.waitForFunction(() => document.querySelectorAll('#ants > *').length >= 3, { timeout: 15000 }).catch(() => {});
  const s = await page.evaluate(() => ({
    title: document.getElementById('race-title')?.textContent.trim(),
    ants: document.querySelectorAll('#ants > *').length,
    stage: (() => { const c = document.getElementById('stage'); if (!c?.width) return 0;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set();
      for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4);
      return seen.size; })(),
    meta: document.getElementById('meta')?.textContent.replace(/\s+/g, ' ').trim(),
  }));
  check('race title rendered', !!s.title, s.title);
  check('three ants listed from the snapshot', s.ants >= 3, `${s.ants} rows`);
  check('stage canvas painted', s.stage > 20, `${s.stage} distinct colours sampled`);
  check('source labelled as snapshot', /snapshot/i.test(s.meta ?? ''), s.meta?.slice(0, 120));
  check('no uncaught page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
