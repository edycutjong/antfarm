import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grade } from '../src/grade.mjs';
import tasks from '../data/tasks.json' with { type: 'json' };

const t = tasks['acme-custom-domain'];
test('current command + record is solved', () => {
  const g = grade(t, 'Run `acme domains add www.example.com --app my-app --force-https`, then create a CNAME for www → ingress.acme-cloud.example');
  assert.equal(g.solved, true);
});
test('outdated v1 answer is wrong and says why', () => {
  const g = grade(t, 'acme domains add www.example.com --https-redirect; CNAME to lb.acme-cloud.example');
  assert.equal(g.solved, false);
  assert.match(g.reason, /outdated/);
});
test('partial answer is wrong', () => {
  assert.equal(grade(t, 'acme domains add www.example.com --force-https').solved, false);
});
test('citation is checked against the gold pages, in any URL form', () => {
  const ok = 'acme domains add www.example.com --force-https; CNAME → ingress.acme-cloud.example';
  assert.equal(grade(t, ok, 'https://antfarm-ax.netlify.app/acme/networking/tls').cited_gold, true);
  assert.equal(grade(t, ok, '/acme/networking/custom-domains.md').cited_gold, true);
  assert.equal(grade(t, ok, '/acme/changelog.html').cited_gold, true);
  const g = grade(t, ok, '/acme/guides/custom-domains-v1');
  assert.equal(g.cited_gold, false);
  assert.equal(g.solved, true); // facts decide; the citation is reported, not graded
  assert.match(g.reason, /not a gold page/);
});
