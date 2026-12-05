// Day-0 T1: tool calling through Netlify AI Gateway from a Netlify Function.
// Token-gated (it spends credits). For each model: one forced tool call on a tiny docs-navigation prompt,
// recording whether the call is valid and the provider-reported token usage.
import { timingSafeEqual } from 'node:crypto';
import { callWithTools } from '../../src/providers.mjs';
import { estimateUsd, estimateCredits, hasPrice } from '../../src/cost.mjs';

const TOOLS = [
  { name: 'search', description: 'Full-text search over a docs site.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'open', description: 'Open a docs page by URL.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
];

const authorized = (req) => {
  const want = process.env.ANTFARM_ADMIN_TOKEN || '';
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
};

export default async (req) => {
  if (!authorized(req)) return Response.json({ error: 'forbidden' }, { status: 403 });
  const { models = [] } = await req.json().catch(() => ({}));
  const results = await Promise.all(models.slice(0, 8).map(async ({ model, effort }) => {
    try {
      const r = await callWithTools({
        model, effort, maxTokens: model.startsWith('gemini-') ? 1024 : 300,
        system: 'You navigate documentation websites by calling tools. Call exactly one tool.',
        user: 'Task: find how to add a custom domain on the docs site https://docs.example.com/. Start with a search.',
        tools: TOOLS,
      });
      const valid = !!(r.toolCall && r.toolCall.args && TOOLS.some((t) => t.name === r.toolCall.name) && Object.values(r.toolCall.args).every((v) => typeof v === 'string' && v.length));
      const usd = estimateUsd(model, r.usage);
      return { model, servedModel: r.servedModel, provider: r.provider, validToolCall: valid, toolCall: r.toolCall, usage: r.usage, stop: r.stop, ms: r.ms, priced: hasPrice(model), est_usd: +usd.toFixed(8), est_credits: +estimateCredits(usd).toFixed(5) };
    } catch (e) {
      return { model, error: `${e.status ?? ''} ${String(e.message || e)}`.trim().slice(0, 400) };
    }
  }));
  return Response.json({ at: new Date().toISOString(), results }, { headers: { 'cache-control': 'no-store' } });
};

export const config = { path: '/fn/probe' };
