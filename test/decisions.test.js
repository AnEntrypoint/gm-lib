import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession, systemPromptFor } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from './support/fake-provider.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-decision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

test('the Node host runs the audit prompt by default, and the browser host does not', (t) => {
  const { root, home } = sandbox(t);
  assert.equal(createNodeHost({ root, home }).auditor, true);
  assert.equal(createNodeHost({ root, home, auditor: false }).auditor, false);
  assert.doesNotMatch(systemPromptFor({ workspace: root, environmentPrompt: 'x' }), /Audit discipline/);
  assert.match(systemPromptFor(createNodeHost({ root, home })), /# Audit discipline/);
});

test('a session on the Node host sends the audit prompt in its system message', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([{ text: 'ok' }]);
  const session = await createGmSession({ host: createNodeHost({ root, home, fetch: provider.fetch }), settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  await session.prompt('hello');
  assert.match(provider.requests[0].body.messages[0].content, /# Audit discipline/);
});
