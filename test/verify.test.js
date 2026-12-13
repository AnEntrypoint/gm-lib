import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyClaim } from '../src/index.js';

const scripted = (verdicts) => ({ check: async ({ index }) => {
  const next = verdicts[index];
  if (next instanceof Error) throw next;
  return next;
} });

test('a claim that no checker refutes is verified', async () => {
  const result = await verifyClaim({ claim: 'the gate is green', ...scripted(['holds', 'holds', 'holds']) });
  assert.deepEqual(result, { claim: 'the gate is green', status: 'verified', votes: { valid: 3, refuted: 0, holds: 3 } });
});

test('two refutations kill a claim', async () => {
  const result = await verifyClaim({ claim: 'x', ...scripted(['refuted', 'holds', 'refuted']) });
  assert.equal(result.status, 'refuted');
  assert.equal(result.votes.refuted, 2);
});

test('one refutation among holds does not kill a claim', async () => {
  const result = await verifyClaim({ claim: 'x', ...scripted(['refuted', 'holds', 'holds']) });
  assert.equal(result.status, 'verified');
});

test('a checker that errors casts no vote, so one error and one refutation still verify with two valid votes', async () => {
  const result = await verifyClaim({ claim: 'x', ...scripted([new Error('boom'), 'refuted', 'holds']) });
  assert.deepEqual(result.votes, { valid: 2, refuted: 1, holds: 1 });
  assert.equal(result.status, 'verified');
});

test('fewer than two valid votes leave a claim unverified', async () => {
  const result = await verifyClaim({ claim: 'x', ...scripted([new Error('boom'), 'holds', new Error('down')]) });
  assert.equal(result.status, 'unverified');
  assert.equal(result.votes.valid, 1);
});
