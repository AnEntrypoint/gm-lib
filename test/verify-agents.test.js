import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const claim = 'the gate is green';

const decide = (refuters) => (body) => {
  const transcript = JSON.stringify(body.messages);
  if (body.messages[0].content.includes('You are a subagent')) {
    const index = Number(/CHECKER (\d+)/.exec(transcript)[1]);
    return { text: index < refuters ? 'REFUTED' : 'HOLDS' };
  }
  if (body.messages.at(-1).role === 'tool') return { text: 'checked' };
  return { tools: [{ name: 'run_code', args: { body: `return await verify_claim({ claim: ${JSON.stringify(claim)}, checkers: 3 });` } }] };
};

const verifyWith = async (t, refuters) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  const provider = scriptedProvider(Array(12).fill(decide(refuters)));
  const host = createNodeHost({ root: join(dir, 'ws'), home: join(dir, 'home'), fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  await session.prompt('check the claim');
  const root = provider.requests.find((request) => !request.body.messages[0].content.includes('You are a subagent') && request.body.messages.at(-1).role === 'tool');
  return JSON.parse(toolMessages(root.body)[0].content);
};

test('two refuting checkers kill the claim, found by real checker subagents run through run_code', async (t) => {
  const result = await verifyWith(t, 2);
  assert.equal(result.claim, claim);
  assert.equal(result.status, 'refuted');
  assert.deepEqual(result.votes, { valid: 3, refuted: 2, holds: 1 });
});

test('one refuting checker among holds leaves the claim verified', async (t) => {
  const result = await verifyWith(t, 1);
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.votes, { valid: 3, refuted: 1, holds: 2 });
});
