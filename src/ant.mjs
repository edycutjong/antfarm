// One ant = one model trying one task on one crawled docs site, one tool call per step.
// State is compact on purpose (task + notebook + current observation), so a 15-step run costs
// a predictable number of tokens instead of growing with every page it has read.
import { callWithTools } from './providers.mjs';
import { estimateUsd } from './cost.mjs';
import { grade } from './grade.mjs';

export const TOOLS = [
  {
    name: 'search',
    description: "Full-text search over the docs site's pages. Returns up to 5 pages with a short snippet.",
    parameters: { type: 'object', properties: { query: { type: 'string' }, notes: { type: 'string', description: 'Optional: facts from the current observation you want to remember (max 40 words).' } }, required: ['query'] },
  },
  {
    name: 'open',
    description: 'Open a page of the docs site by URL or path, the way a plain HTTP fetch sees it (no JavaScript is run).',
    parameters: { type: 'object', properties: { url: { type: 'string' }, notes: { type: 'string', description: 'Optional: facts to remember (max 40 words).' } }, required: ['url'] },
  },
  {
    name: 'follow',
    description: 'Follow a link on the current page, by its link text or its URL.',
    parameters: { type: 'object', properties: { link: { type: 'string' }, notes: { type: 'string', description: 'Optional: facts to remember (max 40 words).' } }, required: ['link'] },
  },
  {
    name: 'answer',
    description: 'Give your final answer to the task and the URL of the page it is based on. Ends your run.',
    parameters: { type: 'object', properties: { text: { type: 'string' }, cited_url: { type: 'string' } }, required: ['text', 'cited_url'] },
  },
];

const words = (s, n) => { const w = s.split(/\s+/).filter(Boolean); return w.length > n ? w.slice(0, n).join(' ') + ' …' : w.join(' '); };

export function systemPrompt(maxSteps) {
  return [
    'You are an AI agent completing a task by reading a documentation website.',
    'Every turn you call exactly one tool: search, open, follow, or answer.',
    `You have at most ${maxSteps} tool calls in total, so be efficient.`,
    'Answer only from what the docs say. Use the notes field to remember facts, because you only see the current page.',
    'Answer as soon as the docs give you everything the task asks for.',
    'Many docs sites publish /llms.txt, an index written for AI agents.',
  ].join('\n');
}

/**
 * runAnt({ store, site, task, ant, model, maxSteps, effort, onStep, usdCap })
 * store: { search(site, q), open(site, url), links(page) }   (see store-pg.mjs)
 * Returns the ant summary row; calls onStep(step) after every step.
 */
export const MAX_STEPS = 15;

export async function runAnt({ store, site, task, ant = 'ant', model, maxSteps = MAX_STEPS, effort, onStep = () => {}, usdCap = 0.05 }) {
  maxSteps = Math.max(1, Math.min(Number(maxSteps) || MAX_STEPS, MAX_STEPS));
  const origin = new URL(site.root_url).origin;
  const rel = (u) => (u && u.startsWith(origin) ? u.slice(origin.length) || '/' : u);
  const notebook = [];
  const opened = new Map();
  let current = null; // current page
  let obs = `You are at the start. The docs home page is ${rel(site.root_url)}`;
  const totals = { in: 0, out: 0, cached: 0, usd: 0 };
  let outcome = 'out_of_steps';
  let final = { answer: null, cited_url: null, grade_reason: 'ran out of steps' };
  let lastProvider = null;
  let executed = 0;
  let lastSig = '';
  let repeats = 0;

  for (let n = 1; n <= maxSteps; n++) {
    executed = n;
    const user = `Task: ${task.prompt}\nDocs site: ${origin} (paths below are on this site)\nThis is tool call ${n} of at most ${maxSteps}.\n\nNotebook (your earlier steps):\n${notebook.length ? notebook.join('\n') : '(empty)'}\n\nCurrent observation:\n${obs}`;
    let r;
    try {
      r = await callWithTools({ model, system: systemPrompt(maxSteps), user, tools: TOOLS, effort, maxTokens: 1024 });
    } catch (e) {
      const step = { n, tool: 'error', arg: '', result_kind: 'error', note: String(e.status ? `${e.status} ${e.message}` : e.message || e).slice(0, 300), in_tokens: 0, out_tokens: 0, ms: 0 };
      await onStep(step);
      outcome = 'error';
      final.grade_reason = step.note;
      break;
    }
    lastProvider = r.provider;
    totals.in += r.usage.in; totals.out += r.usage.out; totals.cached += r.usage.cached;
    totals.usd += estimateUsd(model, r.usage);
    const tc = r.toolCall;
    const memo = tc?.args?.notes ? ` | notes: ${words(String(tc.args.notes), 40)}` : '';
    let step = { n, tool: tc?.name ?? 'none', arg: '', result_kind: 'ok', note: '', page_id: null, in_tokens: r.usage.in, out_tokens: r.usage.out, ms: r.ms };

    const truncated = /max_tokens|length|MAX_TOKENS/.test(String(r.stop ?? ''));
    const sig = tc ? `${tc.name}:${JSON.stringify({ ...(tc.args ?? {}), notes: undefined })}` : 'none';
    repeats = sig === lastSig ? repeats + 1 : 1;
    lastSig = sig;
    if (truncated && (!tc || !tc.args || (tc.name === 'answer' && !String(tc.args.text ?? '').trim()))) {
      // Instrument fault, not a model outcome: the reply hit the output cap before the tool call was complete.
      step = { ...step, tool: tc?.name ?? 'none', result_kind: 'error', note: `harness: output cut off at ${r.usage.out} tokens (stop=${r.stop})` };
      await onStep(step);
      outcome = 'error';
      final.grade_reason = step.note;
      break;
    }
    if (repeats >= 3 && tc?.name !== 'answer') {
      step = { ...step, arg: String(tc?.args?.query ?? tc?.args?.url ?? tc?.args?.link ?? ''), result_kind: 'loop', note: 'same action 3 times in a row' };
      await onStep(step);
      outcome = 'loop';
      final.grade_reason = `stuck: repeated ${tc?.name ?? 'the same call'} 3 times in a row`;
      break;
    }
    if (!tc || !tc.args) {
      step = { ...step, result_kind: 'bad_call', note: tc ? 'tool arguments were not valid JSON' : 'no tool call returned' };
      obs = 'Your last reply did not contain a valid tool call. Call exactly one tool.';
      notebook.push(`#${n} (no valid tool call)`);
    } else if (tc.name === 'answer') {
      const g = grade(task, String(tc.args.text ?? ''), String(tc.args.cited_url ?? ''));
      step = { ...step, arg: String(tc.args.cited_url ?? ''), result_kind: 'answer', note: words(String(tc.args.text ?? ''), 80) };
      final = { answer: String(tc.args.text ?? ''), cited_url: String(tc.args.cited_url ?? ''), grade_reason: g.reason };
      outcome = g.solved ? 'solved' : 'wrong';
      await onStep(step);
      break;
    } else if (tc.name === 'search') {
      const q = String(tc.args.query ?? '').slice(0, 200);
      const hits = await store.search(site, q);
      step = { ...step, arg: q, result_kind: hits.length ? 'ok' : 'no_hits', note: hits.map((h) => h.path).join(' ') };
      obs = hits.length
        ? `Search results for "${q}":\n` + hits.map((h, i) => `${i + 1}. ${h.title} — ${rel(h.url)}\n   "${h.snippet}"`).join('\n')
        : `Search for "${q}" returned no pages.`;
      notebook.push(`#${n} search("${q}") → ${hits.length} hits${memo}`);
    } else {
      // open / follow
      let target = String(tc.name === 'open' ? tc.args.url ?? '' : tc.args.link ?? '').trim();
      step.arg = target;
      if (tc.name === 'follow') {
        const links = current ? await store.links(current) : [];
        const t = target.toLowerCase();
        const hit = links.find((l) => l.anchor.toLowerCase() === t) || links.find((l) => l.dst_url === target || rel(l.dst_url) === target || l.dst_url.endsWith(target)) || links.find((l) => t && l.anchor.toLowerCase().includes(t));
        target = hit ? hit.dst_url : null;
      }
      if (!target) {
        step.result_kind = 'bad_call';
        step.note = 'no such link on the current page';
        obs = `There is no link "${step.arg}" on the current page.` + (current ? '' : ' You have not opened a page yet.');
        notebook.push(`#${n} follow("${words(step.arg, 8)}") → no such link${memo}`);
      } else {
        const page = await store.open(site, target);
        const count = (opened.get(page?.url ?? target) ?? 0) + 1;
        opened.set(page?.url ?? target, count);
        if (!page || page.status >= 400) {
          // A stored error row exists only because a page links to it: that is a dead link. Unknown URLs are just not found.
          const code = page?.status || 404;
          step = { ...step, arg: page?.url ?? target, page_id: page?.id ?? null, result_kind: page ? 'dead_link' : 'not_found', note: page ? `dead link (${code})` : '404' };
          obs = `${rel(page?.url ?? target)}: ${code} ${code === 404 ? 'Not Found' : 'Error'}.`;
          notebook.push(`#${n} ${tc.name}(${rel(page?.url ?? target)}) → ${code}${memo}`);
        } else {
          current = page;
          step.page_id = page.id;
          step.arg = page.url;
          const links = await store.links(page);
          const linkList = links.slice(0, 25).map((l) => `[${l.anchor || '(no text)'}](${rel(l.dst_url)})`).join(' ');
          if (count >= 3) {
            step.result_kind = 'loop';
            step.note = `opened ${count} times`;
          } else if (page.words_nojs === 0) {
            step.result_kind = 'empty_js';
            step.note = '0 words without JavaScript';
          }
          obs = page.words_nojs === 0
            ? `Page: ${rel(page.url)}\nThe server returned HTML with 0 words of readable text (the page only renders with JavaScript, which you cannot run).\nLinks on this page: ${linkList || '(none)'}`
            : `Page: ${rel(page.url)}\nTitle: ${page.title}\nWords: ${page.words_nojs}\n---\n${words(page.text_nojs, 350)}\n---\nLinks on this page: ${linkList || '(none)'}`;
          if (count >= 3) obs = `You have already opened ${page.url} ${count - 1} times.\n` + obs;
          notebook.push(`#${n} ${tc.name}(${page.path}) → ${page.words_nojs === 0 ? '0 words without JavaScript' : `"${page.title}", ${page.words_nojs} words`}${memo}`);
        }
      }
    }
    await onStep(step);
    if (totals.usd > usdCap) { outcome = 'capped'; final.grade_reason = `stopped by the harness: estimated cost cap $${usdCap} reached after ${n} steps`; break; }
  }

  return {
    ant, provider: lastProvider ?? 'unknown', model, outcome,
    steps: executed,
    in_tokens: totals.in, out_tokens: totals.out, cached_tokens: totals.cached, est_usd: +totals.usd.toFixed(8),
    ...final,
  };
}
