import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// Scripted provider: the ant loop is tested without any network call.
const script = [];
mock.module('../src/providers.mjs', { namedExports: { callWithTools: async () => script.shift(), providerOf: () => 'openai' } });
const { runAnt } = await import('../src/ant.mjs');
const task = { id: 't', prompt: 'p', gold_facts: ['acme domains add', '--force-https', 'CNAME', 'ingress.acme-cloud.example'], stale_facts: ['lb.acme-cloud.example'] };
const site = { id: 1, root_url: 'https://x.example/acme/' };
const page = { id: 1, url: 'https://x.example/acme/tls', path: '/acme/tls', title: 'TLS', status: 200, text_nojs: 'use --force-https', words_nojs: 2 };
const store = { search: async () => [], open: async () => page, links: async () => [] };
const call = (name, args, extra = {}) => ({ provider: 'openai', toolCall: { name, args }, usage: { in: 100, out: 10, cached: 0 }, ms: 1, stop: 'tool_calls', ...extra });

test('a correct answer is graded solved by facts, not by the model', async () => {
  script.push(call('open', { url: '/acme/tls' }), call('answer', { text: 'acme domains add www.example.com --force-https; CNAME → ingress.acme-cloud.example', cited_url: '/acme/tls' }));
  const r = await runAnt({ store, site, task, model: 'gpt-5-nano', maxSteps: 5 });
  assert.equal(r.outcome, 'solved');
  assert.equal(r.steps, 2);
  assert.equal(r.in_tokens, 200);
});
test('three identical actions in a row = dead by loop', async () => {
  script.push(call('search', { query: 'x' }), call('search', { query: 'x' }), call('search', { query: 'x' }));
  const steps = [];
  const r = await runAnt({ store, site, task, model: 'gpt-5-nano', maxSteps: 10, onStep: (s) => steps.push(s) });
  assert.equal(r.outcome, 'loop');
  assert.equal(steps.at(-1).result_kind, 'loop');
});
test('an answer cut off by the output cap is a harness error, never graded', async () => {
  script.push(call('answer', { text: '' }, { stop: 'max_tokens', usage: { in: 100, out: 1024, cached: 0 } }));
  const r = await runAnt({ store, site, task, model: 'claude-sonnet-5-5', maxSteps: 5 });
  assert.equal(r.outcome, 'error');
  assert.match(r.grade_reason, /harness: output cut off/);
});
test('the per-ant cost cap stops a run as "capped" (a harness stop, never a model outcome)', async () => {
  for (let i = 0; i < 5; i++) script.push(call('search', { query: `q${i}` }, { usage: { in: 2000, out: 200, cached: 0 } }));
  const r = await runAnt({ store, site, task, model: 'claude-sonnet-5-5', maxSteps: 15, usdCap: 0.01 });
  assert.equal(r.outcome, 'capped');
  assert.equal(r.steps, 2); // 2 × (2000 × $2 + 200 × $10)/1e6 = $0.012 > $0.01
  assert.match(r.grade_reason, /harness: estimated cost cap|cost cap \$0.01/);
  script.length = 0;
});
test('the step cap is 15 whatever the caller asks for', async () => {
  for (let i = 0; i < 20; i++) script.push(call('search', { query: `q${i}` }));
  const steps = [];
  const r = await runAnt({ store, site, task, model: 'gpt-5-nano', maxSteps: 40, onStep: (s) => steps.push(s) });
  assert.equal(r.outcome, 'out_of_steps');
  assert.equal(steps.length, 15);
  script.length = 0;
});
