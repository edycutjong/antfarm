// Browser smoke test of the judged path on a deployed URL: first paint replays a recorded race with no input,
// the canvas draws, ants move, no console errors. Optional screenshots go to --shots <dir> (outside this repo).
// usage: node scripts/smoke.mjs <url> [--shots dir] [--width 1440] [--wait 6000] [--click-fix] [--block-api]
//   --block-api: the Server never answers /api/* (a cold or failing Server) → first paint must come from the snapshot
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const url = args[0];
const shots = opt('--shots', null), width = Number(opt('--width', 1440)), wait = Number(opt('--wait', 6000));
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (shots) mkdirSync(shots, { recursive: true });

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-first-run'] });
const page = await browser.newPage();
await page.setViewport({ width, height: width < 600 ? 812 : 900, deviceScaleFactor: 1 });
const errors = [];
const blockApi = args.includes('--block-api');
if (blockApi) {
  await page.setRequestInterception(true);
  page.on('request', (r) => (new URL(r.url()).pathname.startsWith('/api/') ? r.abort('connectionrefused') : r.continue()));
}
page.on('console', (m) => { if (m.type() === 'error' && !(blockApi && /ERR_CONNECTION_REFUSED/.test(m.text()))) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
page.on('requestfailed', (r) => { if (!(blockApi && r.url().includes('/api/'))) errors.push(`requestfailed ${r.url()} ${r.failure()?.errorText}`); });
const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
const shellMs = Date.now() - t0;
await page.waitForFunction(() => window.__antfarm?.events > 0, { timeout: 25000 });
const firstReplayMs = Date.now() - t0;
const a = await page.evaluate(() => ({ ...window.__antfarm }));
await new Promise((r) => setTimeout(r, wait));
const b = await page.evaluate(() => ({ ...window.__antfarm, logItems: document.querySelectorAll('#log li').length, title: document.getElementById('race-title').textContent, headline: document.getElementById('headline').textContent, fixes: document.querySelectorAll('#fixes li').length, hscroll: document.documentElement.scrollWidth > document.documentElement.clientWidth }));
if (shots) await page.screenshot({ path: `${shots}/replay-${width}.png` });
let fix = null;
if (args.includes('--click-fix')) {
  const enabled = await page.$eval('#fix', (b) => !b.disabled);
  if (enabled) {
    await page.click('#fix');
    await page.waitForFunction((id) => window.__antfarm.race !== id, { timeout: 20000 }, b.race);
    await new Promise((r) => setTimeout(r, wait));
    fix = await page.evaluate(() => ({ ...window.__antfarm, title: document.getElementById('race-title').textContent, headline: document.getElementById('headline').textContent }));
    await page.evaluate(() => window.scrollTo(0, 0));
    if (shots) await page.screenshot({ path: `${shots}/fix-${width}.png` });
  } else fix = { enabled: false, note: await page.$eval('#fix-note', (n) => n.textContent) };
}
if (shots) await page.screenshot({ path: `${shots}/full-${width}.png`, fullPage: true });
await browser.close();
const out = { url, width, shellMs, firstReplayMs, atFirstReplay: a, after: b, fix, errors };
console.log(JSON.stringify(out, null, 1));
process.exit(errors.length || !b.logItems || b.hscroll ? 1 : 0);
