import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { feedGmTui, runGmTui } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const stripAnsi = (text) => text.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z]/g, '');

const until = async (check, ms = 5000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting for the TUI');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('the TUI renders a turn with a tool call to a terminal and exits on /quit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-tui-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const provider = scriptedProvider([{ tools: [{ name: 'Bash', args: { command: 'echo rendered' } }] }, { text: 'The **answer** is here.' }]);
  const host = createNodeHost({ root: dir, home: dir, fetch: provider.fetch });
  let screen = '';
  const term = { cols: 100, rows: 30, write: (text) => { screen += text; } };
  const saved = [];
  const exit = runGmTui(term, { settings: fakeSettings(), history: { load: () => [], save: (history) => saved.push(history) } }, host);
  await until(() => stripAnsi(screen).includes('fake/model'));
  feedGmTui('show me\r');
  await until(() => stripAnsi(screen).includes('answer is here'));
  const plain = stripAnsi(screen);
  assert.match(plain, /show me/);
  assert.match(plain, /writing Bash arguments/);
  assert.match(plain, /echo rendered/);
  assert.ok(screen.includes('\x1b[1m'));
  feedGmTui('/quit\r');
  assert.equal(await exit, 0);
  assert.ok(saved.at(-1).includes('show me'));
});
