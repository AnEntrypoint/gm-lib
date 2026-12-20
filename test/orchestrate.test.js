import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORCHESTRATE_RULES, SUPERAGENT_TOOLS, createGmSession, createSuperagentTools } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

test('the orchestrate rules carry every section in order and every rule line', () => {
  const headings = ['## Time', '## Calls', '## Specs', '## Cycle', '## Decisions', '## Sending', '## Deciding', '## Keeping iterations short', '## Host', '## Session start'];
  let at = 0;
  for (const heading of headings) {
    const found = ORCHESTRATE_RULES.indexOf(heading, at);
    assert.ok(found > at || (found === 0 && at === 0), heading);
    at = found;
  }
  const rules = ORCHESTRATE_RULES.split('\n').filter((line) => /^(- |\d+\. )/.test(line));
  assert.ok(rules.length >= 58, String(rules.length));
  assert.doesNotMatch(ORCHESTRATE_RULES, /hyperagent/i);
});

test('the orchestrate rules name only calls the root is offered and fields cycle returns', () => {
  for (const tool of SUPERAGENT_TOOLS) assert.match(ORCHESTRATE_RULES, new RegExp(`\\b${tool.name}\\b`), tool.name);
  for (const absent of [/\bwatch\b/, /gm gate (list|history|wake)/, /\bBash\b/, /read them directly/, /\bswap\b/, /orphan processes/, /post-commit hook/, /install it/, /chosen model/, /as subagents/, /trusted by its harness/, /reconcile lists/]) assert.doesNotMatch(ORCHESTRATE_RULES, absent);
  assert.match(ORCHESTRATE_RULES, /instruct takes no model/);
  assert.match(ORCHESTRATE_RULES, /no file, shell, git, gate or subagent tool/);
});

const barrierBackend = () => {
  let open = 0;
  let peak = 0;
  return {
    peak: () => peak,
    list: () => ({ peers: ['a', 'b'], projects: [] }),
    start: () => ({}),
    cycle: () => ({}),
    stop: () => ({}),
    status: () => [],
    journal: () => [],
    instruct: async (name) => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 150));
      open -= 1;
      return { name, exitCode: 0, text: `${name} done`, stderr: '' };
    },
  };
};

const dispatch = async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-orch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const backend = barrierBackend();
  const provider = scriptedProvider([
    { tools: [{ name: 'instruct', args: { name: 'a', prompt: 'go' } }, { name: 'instruct', args: { name: 'b', prompt: 'go' } }] },
    { text: 'both ended' },
  ]);
  const host = createNodeHost({ root: dir, home: dir, fetch: provider.fetch, superagentTools: () => createSuperagentTools(backend) });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, scope: 'superagent' });
  t.after(() => session.close());
  assert.equal(await session.prompt('dispatch'), 'both ended');
  return { dir, backend, provider };
};

test('instructs to two peers in one step run at once', async (t) => {
  const { backend } = await dispatch(t);
  assert.equal(backend.peak(), 2);
});

test('the superagent root is told it has no shell or file tool', async (t) => {
  const { dir, provider } = await dispatch(t);
  const system = provider.requests[0].body.messages[0].content;
  assert.match(system, /superagent dispatcher/);
  assert.match(system, /There is no Bash, run_code, file, git, gate or subagent tool here/);
  assert.ok(system.indexOf('There is no WaitFor here: you wait for a peer with its instruct call') > system.indexOf('such as WaitFor'));
  assert.doesNotMatch(system, /The Bash tool starts a fresh bash process/);
  assert.doesNotMatch(system, /run_code bodies run in this Node process/);
  const full = await createGmSession({ host: createNodeHost({ root: dir, home: dir, fetch: provider.fetch }), settings: fakeSettings(), interactive: false });
  t.after(() => full.close());
  assert.ok(full.offered().includes('run_code'));
});

test('the superagent root is not told about event subscriptions it cannot make, and a full session is', async (t) => {
  const { dir, provider } = await dispatch(t);
  const root = JSON.stringify(provider.requests[0].body.messages);
  assert.doesNotMatch(root, /events_on/);
  const full = await createGmSession({ host: createNodeHost({ root: dir, home: dir, fetch: provider.fetch }), settings: fakeSettings(), interactive: false });
  t.after(() => full.close());
  await full.prompt('hello');
  assert.match(JSON.stringify(provider.requests.at(-1).body.messages), /events_on/);
});
