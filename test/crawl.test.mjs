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
