// Fixes are applied to a COPY of a crawled site, never to the original rows, so a before/after re-race is real.
// llms_txt: publish /llms.txt (an index for agents) plus a Markdown twin of every page, built from the JS-rendered text
// when the plain-HTTP text is empty. This is what a docs team can ship. The ants are not told that this copy has it, but their
// instructions (ant.mjs systemPrompt) say that many docs sites publish /llms.txt, so every race, before and after, carries that hint.
const firstSentence = (t) => (t.replace(/\s+/g, ' ').match(/^.{20,200}?[.!?](\s|$)/)?.[0] ?? t.slice(0, 160)).trim();

export function buildLlmsTxtCopy(site, pages, edges) {
  const root = new URL(site.root_url);
  const live = pages.filter((p) => p.status === 200);
  const twinUrl = (p) => (p.url.endsWith('/') ? p.url + 'index.md' : p.url.replace(/\.html?$/, '') + '.md');
  const body = (p) => (p.words_nojs > 0 ? p.text_nojs : p.text_js ?? '');
  const lines = [`# ${site.slug} documentation`, '', '> Index for AI agents. Every page has a Markdown twin with the full text, including pages that otherwise need JavaScript.', '', '## Pages', ''];
  for (const p of live) {
    const b = body(p);
    if (!b) continue;
    lines.push(`- [${p.title.replace(/ · .*$/, '')}](${twinUrl(p)}): ${firstSentence(b)}${p.orphan ? ' (not linked from the site navigation)' : ''}`);
  }
  const llms = lines.join('\n');
  const linksOf = new Map();
  for (const e of edges) (linksOf.get(e.src_id) ?? linksOf.set(e.src_id, []).get(e.src_id)).push({ href: e.dst_url, anchor: e.anchor });
  const out = live.map((p) => ({ url: p.url, path: p.path, title: p.title, status: p.status, text: p.text_nojs, words: p.words_nojs, text_js: p.text_js, words_js: p.words_js, links: linksOf.get(p.id) ?? [] }));
  for (const p of live) {
    const b = body(p);
    if (b) out.push({ url: twinUrl(p), path: new URL(twinUrl(p)).pathname, title: p.title, status: 200, text: b, words: b.split(/\s+/).filter(Boolean).length, links: [] });
  }
  const llmsUrl = `${root.origin}${root.pathname.replace(/\/$/, '')}/llms.txt`;
  out.push({ url: llmsUrl, path: new URL(llmsUrl).pathname, title: 'llms.txt', status: 200, text: llms, words: llms.split(/\s+/).length, links: [] });
  // the site root also answers /llms.txt at the origin when the docs live under a path
  if (!llmsUrl.startsWith(`${root.origin}/llms.txt`)) out.push({ url: `${root.origin}/llms.txt`, path: '/llms.txt', title: 'llms.txt', status: 200, text: llms, words: llms.split(/\s+/).length, links: [] });
  return { pages: out, llms };
}
