import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORCHESTRATE_RULES, createGmSession, createSuperagentTools } from '../src/index.js';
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
