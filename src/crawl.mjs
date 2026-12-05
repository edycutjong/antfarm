// Polite docs crawler: robots.txt respected, a generic honest user agent, at most `rps` request starts per second.
// It records what a plain-HTTP agent sees (no JavaScript): title, visible text, word count and links.
import { parse } from 'node-html-parser';

export const USER_AGENT = 'AntFarmBot/0.1 (docs agent-experience crawler; +https://antfarm-ax.netlify.app/)';

export function htmlToPage(html, url) {
  const doc = parse(html, { blockTextElements: { script: false, style: false, noscript: true, pre: true } });
  const title = (doc.querySelector('title')?.text ?? '').trim();
  const links = [];
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || /^(mailto|javascript|tel):/i.test(href)) continue;
    let abs;
    try { abs = new URL(href, url); } catch { continue; }
    abs.hash = '';
    links.push({ href: abs.toString(), anchor: a.text.replace(/\s+/g, ' ').trim().slice(0, 120) });
  }
  for (const el of doc.querySelectorAll('script, style, template, svg')) el.remove();
  const main = doc.querySelector('main') ?? doc.querySelector('article') ?? doc.querySelector('body') ?? doc;
  const text = main.structuredText.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text, words: countWords(text), links };
}

export const countWords = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’_.-]*/gu) ?? []).length;

export function parseRobots(txt, ua = 'AntFarmBot') {
  // Minimal robots.txt: groups for our UA token or '*'; Allow/Disallow by longest prefix match.
  const groups = [];
  let cur = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, k, v] = m;
    const key = k.toLowerCase();
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && cur) cur.rules.push({ allow: key === 'allow', path: v });
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && ua.toLowerCase().includes(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  return (path) => {
    let best = null;
    for (const r of rules) {
      if (!r.path) continue;
      const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
      if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    }
    return !best || best.allow;
  };
}

/**
 * BFS crawl from `start`, staying under `prefix` (an absolute URL prefix).
 * Returns { pages: [{url, path, status, title, text, words, links}], robots: {...}, llmsTxt, elapsedMs, requests }.
 */
export async function crawl({ start, prefix = start, sitemap = null, max = 150, rps = 1, ua = USER_AGENT, timeoutMs = 15000, log = () => {} }) {
  const t0 = Date.now();
  const origin = new URL(start).origin;
  let requests = 0;
  let nextSlot = Date.now();
  const politeFetch = async (url, init = {}) => {
    const wait = nextSlot - Date.now();
    nextSlot = Math.max(Date.now(), nextSlot) + 1000 / rps;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    requests++;
    return fetch(url, { ...init, redirect: 'follow', headers: { 'user-agent': ua, accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' }, signal: AbortSignal.timeout(timeoutMs) });
  };

  const robotsRes = await politeFetch(origin + '/robots.txt').catch(() => null);
  const robotsTxt = robotsRes?.ok ? await robotsRes.text() : '';
  const allowed = parseRobots(robotsTxt);
  const llmsRes = await politeFetch(origin + '/llms.txt', { method: 'HEAD' }).catch(() => null);

  const norm = (u) => { const x = new URL(u); x.hash = ''; x.search = ''; return x.toString(); };
  const queue = [norm(start)];
  const seen = new Set(queue);
  let sitemapUrls = 0;
  if (sitemap) {
    const sm = await politeFetch(sitemap).catch(() => null);
    const xml = sm?.ok ? await sm.text() : '';
    for (const [, loc] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      const u = norm(new URL(loc, sitemap).toString());
      if (u.startsWith(prefix) && !seen.has(u)) { seen.add(u); queue.push(u); sitemapUrls++; }
    }
  }
  const pages = [];
  let blocked = 0;
  // Two requests may be in flight; starts are still paced at `rps`.
  let inflight = 0;
  const worker = async () => {
    while (pages.length + inflight < max) {
      if (!queue.length) { if (!inflight) break; await new Promise((r) => setTimeout(r, 50)); continue; }
      const url = queue.shift();
      inflight++;
      try { await visit(url); } finally { inflight--; }
    }
  };
  const visit = async (url) => {
    {
      const path = new URL(url).pathname;
      if (!allowed(path)) { blocked++; return; }
      let res;
      try { res = await politeFetch(url); } catch (e) { pages.push({ url, path, status: 0, title: '', text: '', words: 0, links: [], error: String(e.message || e) }); return; }
      const finalUrl = norm(res.url || url);
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok || !ctype.includes('html')) {
        pages.push({ url, path, status: res.status, title: '', text: '', words: 0, links: [], ctype });
        await res.body?.cancel();
        return;
      }
      const page = { url, path, status: res.status, ...(finalUrl !== url ? { redirectedTo: finalUrl } : {}), ...htmlToPage(await res.text(), finalUrl) };
      pages.push(page);
      log(`${pages.length}/${max} ${res.status} ${path} (${page.words} words)`);
      for (const l of page.links) {
        const u = norm(l.href);
        if (u.startsWith(prefix) && !seen.has(u) && !/\.(png|jpe?g|gif|svg|webp|pdf|zip|css|js|json|xml|ico|mp4|woff2?)$/i.test(u)) { seen.add(u); queue.push(u); }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return {
    start, prefix, pages,
    robots: { found: !!robotsTxt, blockedUrls: blocked },
    sitemapUrls,
    llmsTxt: !!llmsRes?.ok,
    elapsedMs: Date.now() - t0,
    requests,
    queuedNotFetched: queue.length,
  };
}
