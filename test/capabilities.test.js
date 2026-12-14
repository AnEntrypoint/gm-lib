import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { createSuperagent, createSuperagentTools } from '../src/node/superagent.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const NAMED_VERBS = ['schedule_add', 'schedule_list', 'schedule_remove', 'row_add', 'row_done', 'tdd_begin', 'tdd_add', 'tdd_run', 'tdd_clean', 'quarantine', 'verify_claim', 'Bash', 'read_file'];

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-capabilities-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

test('the full scope lists the capabilities, and every verb the list names exists in the session', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: 'return { verbs: await verbs({ names: true }), call: typeof call };' } }] },
    { text: 'listed' },
  ]);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  await session.prompt('what can you do');
  const system = provider.requests[0].body.messages[0].content;
  assert.match(system, /# Capabilities/);
  for (const name of ['schedule_add({', 'row_add({', 'tdd_add({', 'verify_claim({', 'quarantine({', 'call("name"']) assert.ok(system.includes(name), name);
  const listed = JSON.parse(toolMessages(provider.requests[1].body)[0].content);
  for (const name of NAMED_VERBS) assert.ok(listed.verbs.includes(name), `${name} is named in the capabilities but not offered`);
  assert.equal(listed.call, 'function');
  assert.ok(Array.isArray(listed.verbs) && listed.verbs.length > 10);
});

test('the superagent root keeps its orchestrate prompt and gets no capability list', async (t) => {
  const { root, home } = sandbox(t);
  const superagent = createSuperagent({ root, home, env: {} });
  const provider = scriptedProvider([{ text: 'ready' }]);
  const host = createNodeHost({ root, home, fetch: provider.fetch, superagentTools: () => createSuperagentTools(superagent) });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, scope: 'superagent' });
  t.after(() => session.close());
  await session.prompt('hello');
  const system = provider.requests[0].body.messages[0].content;
  assert.match(system, /# Orchestrate/);
  assert.doesNotMatch(system, /# Capabilities/);
});
