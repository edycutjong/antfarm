import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToPage, parseRobots, countWords } from '../src/crawl.mjs';

test('JS-only shell has 0 words for a plain-HTTP agent', () => {
  const p = htmlToPage('<html><head><title>X</title></head><body><div id="root"></div><script>document.body.innerHTML="lots of words here"</script></body></html>', 'https://a.example/x');
  assert.equal(p.words, 0);
  assert.equal(p.title, 'X');
});
test('links are absolute and fragments dropped', () => {
  const p = htmlToPage('<body><main><a href="/b#top">B</a> <a href="mailto:x@y">m</a> hello world</main></body>', 'https://a.example/x/');
  assert.deepEqual(p.links, [{ href: 'https://a.example/b', anchor: 'B' }]);
  assert.equal(p.words, 4); // link text is visible text too
});
test('robots: longest match wins, Allow beats Disallow on tie', () => {
  const ok = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/ok\n');
  assert.equal(ok('/private/x'), false);
  assert.equal(ok('/private/ok/1'), true);
  assert.equal(ok('/public'), true);
});
test('word count', () => assert.equal(countWords("acme domains add www.example.com --force-https it's"), 6));
import { parseLlmsTxtLinks, hasMdTwin } from '../src/crawl.mjs';
test('llms.txt links tell which pages have a Markdown twin', () => {
  const L = parseLlmsTxtLinks('# Docs\n- [A](/docs/a.md): first\n- [B](https://e.example/docs/b/index.md)\nAlso https://e.example/docs/c.md.\n', 'https://e.example/llms.txt');
  assert.deepEqual([...L], ['https://e.example/docs/a.md', 'https://e.example/docs/b/index.md', 'https://e.example/docs/c.md']);
  assert.equal(hasMdTwin('https://e.example/docs/a', L), true);
  assert.equal(hasMdTwin('https://e.example/docs/a.html', L), true);
  assert.equal(hasMdTwin('https://e.example/docs/b/', L), true);
  assert.equal(hasMdTwin('https://e.example/docs/z', L), false);
  assert.equal(hasMdTwin('https://e.example/docs/a', new Set()), false);
});

import { createServer } from 'node:http';
import { crawl } from '../src/crawl.mjs';
async function withSite(robots, fn) {
  const hits = [];
  const srv = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(robots.status, { 'content-type': 'text/plain' }); return res.end(robots.body ?? ''); }
    if (req.url === '/llms.txt') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<body><main>hello docs page</main></body>');
  }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  try { return await fn(`http://localhost:${srv.address().port}`, hits); } finally { srv.close(); }
}
test('robots.txt that cannot be reached (5xx) means do not crawl; a 404 means no rules; a Disallow is counted and never fetched', async () => {
  await withSite({ status: 503 }, async (o, hits) => {
    const r = await crawl({ start: `${o}/docs/`, prefix: `${o}/`, max: 5, rps: 200 });
    assert.equal(r.pages.length, 0);
    assert.deepEqual([r.robots.unreachable, r.robots.blockedUrls], [true, 1]);
    assert.ok(!hits.includes('/docs/') && !hits.includes('/llms.txt'));
  });
  await withSite({ status: 404 }, async (o) => {
    const r = await crawl({ start: `${o}/docs/`, prefix: `${o}/`, max: 5, rps: 200 });
    assert.equal(r.pages.length, 1);
    assert.deepEqual([r.robots.found, r.robots.unreachable], [false, false]);
  });
  await withSite({ status: 200, body: 'User-agent: *\nDisallow: /docs/\n' }, async (o, hits) => {
    const r = await crawl({ start: `${o}/docs/`, prefix: `${o}/`, max: 5, rps: 200 });
    assert.equal(r.pages.length, 0);
    assert.equal(r.robots.blockedUrls, 1);
    assert.ok(!hits.includes('/docs/'));
  });
});
