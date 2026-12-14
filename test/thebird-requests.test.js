import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession, verbScope } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

test('verbScope is exported from the package index for hosts that bind verbs themselves', () => {
  const scope = verbScope(['read_file', 'console', 'my-tool'], async () => 'ok');
  assert.deepEqual(scope.names, ['read_file', 'call']);
});

test('a refused finish does not count as a turn: rewind(1) removes the whole turn, refusal included', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-refusal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'h'));
  mkdirSync(join(dir, 'w'));
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await row_add({ text: 'pending' });" } }] },
    { text: 'done' },
    { tools: [{ name: 'run_code', args: { body: "return await row_done({ id: 'row-1' });" } }] },
    { text: 'finished' },
  ]);
  const host = createNodeHost({ root: join(dir, 'w'), home: join(dir, 'h'), fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  await session.prompt('one turn with a refusal');
  assert.equal(provider.requests.length, 4);
  const rewound = await session.rewind(1);
  assert.equal(rewound.turns, 1);
  assert.equal(session.messageCount(), 0);
});
