// One tool-calling interface over three providers, all reached through Netlify AI Gateway.
// The official SDKs read the keys and base URLs that Netlify injects (OPENAI_*, ANTHROPIC_*, GEMINI_* / GOOGLE_GEMINI_BASE_URL),
// so there is no key handling here at all.
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';

let openai, anthropic, gemini;
// Models that rejected a request shape once; remembered per instance so later steps skip the failing attempt.
const needsNoneEffort = new Set();
const needsAutoTool = new Set();
const oa = () => (openai ??= new OpenAI());
const an = () => (anthropic ??= new Anthropic());
const ge = () => (gemini ??= new GoogleGenAI({}));

export function providerOf(model) {
  if (model.startsWith('claude-')) return 'anthropic';
  if (model.startsWith('gemini-')) return 'gemini';
  return 'openai';
}

/**
 * tools: [{ name, description, parameters: JSON schema object }]
 * Returns { provider, model, toolCall: {name, args} | null, text, usage: {in, out, cached, reasoning}, ms, stop }
 * Forces a tool call (the ant must act every step).
 */
export async function callWithTools({ model, system, user, tools, maxTokens = 400, effort }) {
  const provider = providerOf(model);
  const t0 = Date.now();
  let out;
  if (provider === 'anthropic') out = await callAnthropic({ model, system, user, tools, maxTokens });
  else if (provider === 'gemini') out = await callGemini({ model, system, user, tools, maxTokens });
  else out = await callOpenAI({ model, system, user, tools, maxTokens, effort });
  return { provider, model, ...out, ms: Date.now() - t0 };
}

async function callOpenAI({ model, system, user, tools, maxTokens, effort }) {
  const req = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    tool_choice: 'required',
    max_completion_tokens: maxTokens,
  };
  if (effort) req.reasoning_effort = needsNoneEffort.has(model) ? 'none' : effort;
  let r;
  try {
    r = await oa().chat.completions.create(req);
  } catch (e) {
    // gpt-6.x on chat completions only accepts function tools with reasoning_effort 'none' (Gateway 400, 2026-12-05).
    if (e.status === 400 && /reasoning_effort to 'none'/.test(e.message || '')) needsNoneEffort.add(model), r = await oa().chat.completions.create({ ...req, reasoning_effort: 'none' });
    else throw e;
  }
  const msg = r.choices?.[0]?.message ?? {};
  const tc = msg.tool_calls?.[0];
  let toolCall = null;
  if (tc?.function) {
    try { toolCall = { name: tc.function.name, args: JSON.parse(tc.function.arguments || '{}') }; }
    catch { toolCall = { name: tc.function.name, args: null, badJson: tc.function.arguments }; }
  }
  const u = r.usage ?? {};
  return {
    toolCall,
    text: msg.content ?? '',
    stop: r.choices?.[0]?.finish_reason,
    usage: {
      in: u.prompt_tokens ?? 0,
      out: u.completion_tokens ?? 0,
      cached: u.prompt_tokens_details?.cached_tokens ?? 0,
      reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
    },
    servedModel: r.model,
  };
}

async function callAnthropic({ model, system, user, tools, maxTokens }) {
  const req = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
    tool_choice: { type: needsAutoTool.has(model) ? 'auto' : 'any' },
  };
  let r;
  try {
    r = await an().messages.create(req);
  } catch (e) {
    // Some newer models reject forced tool_choice ('any'/'tool'); fall back to 'auto' (the system prompt already demands one tool call).
    if (e.status === 400 && /tool_choice/.test(e.message || '')) needsAutoTool.add(model), r = await an().messages.create({ ...req, tool_choice: { type: 'auto' } });
    else throw e;
  }
  const tu = r.content?.find((c) => c.type === 'tool_use');
  const u = r.usage ?? {};
  return {
    toolCall: tu ? { name: tu.name, args: tu.input ?? {} } : null,
    text: r.content?.filter((c) => c.type === 'text').map((c) => c.text).join('') ?? '',
    stop: r.stop_reason,
    usage: {
      in: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      out: u.output_tokens ?? 0,
      cached: u.cache_read_input_tokens ?? 0,
      reasoning: 0,
    },
    servedModel: r.model,
  };
}

async function callGemini({ model, system, user, tools, maxTokens }) {
  const r = await ge().models.generateContent({
    model,
    contents: [{ role: 'user', parts: [{ text: user }] }],
    config: {
      systemInstruction: system,
      maxOutputTokens: maxTokens,
      tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
      toolConfig: { functionCallingConfig: { mode: 'ANY' } },
    },
  });
  const fc = r.functionCalls?.[0];
  const u = r.usageMetadata ?? {};
  return {
    toolCall: fc ? { name: fc.name, args: fc.args ?? {} } : null,
    text: (() => { try { return r.text ?? ''; } catch { return ''; } })(),
    stop: r.candidates?.[0]?.finishReason,
    usage: {
      in: u.promptTokenCount ?? 0,
      // thoughts are billed as output
      out: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      cached: u.cachedContentTokenCount ?? 0,
      reasoning: u.thoughtsTokenCount ?? 0,
    },
    servedModel: r.modelVersion ?? model,
  };
}
