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
