import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession, createRun, VERIFICATION_MODES } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-verification-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

const scenario = async (t, steps, options = {}) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider(steps);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all', ...options });
  t.after(() => session.close());
  const answer = await session.prompt('write a note');
  const refusals = provider.requests.at(-1).body.messages.filter((message) => message.role === 'user' && /^Finish is refused/.test(String(message.content)));
  return { answer, provider, refusals };
};

const write = { tools: [{ name: 'write_file', args: { path: 'note.md', content: 'x' } }] };

test('by default a changed file is verified by reading it back after its last write, so a file with nothing to run needs one read, not three refusals', async (t) => {
  const result = await scenario(t, [write, { text: 'done' }, { tools: [{ name: 'read_file', args: { path: 'note.md' } }] }, { text: 'verified' }]);
  assert.equal(result.answer, 'verified');
  assert.equal(result.provider.requests.length, 4);
  assert.equal(result.refusals.length, 1);
  assert.match(result.refusals[0].content, /changed file not verified after its last write: note\.md/);
  assert.match(result.refusals[0].content, /reading it back/);
});

test('a read before the last write does not verify it, and a read of another path does not either', async (t) => {
  const result = await scenario(t, [
    { tools: [{ name: 'write_file', args: { path: 'a.md', content: '1' } }] },
    { tools: [{ name: 'read_file', args: { path: 'a.md' } }] },
    { tools: [{ name: 'write_file', args: { path: './a.md', content: '2' } }, { name: 'write_file', args: { path: 'b.md', content: '2' } }] },
    { tools: [{ name: 'read_file', args: { path: 'b.md' } }] },
    { text: 'done' },
    { tools: [{ name: 'read_file', args: { path: 'a.md' } }] },
    { text: 'verified' },
  ]);
  assert.equal(result.answer, 'verified');
  assert.equal(result.refusals.length, 1);
  assert.match(result.refusals[0].content, /not verified after its last write: \.\/a\.md/);
  assert.doesNotMatch(result.refusals[0].content, /b\.md/);
});

test('verification run keeps the strict rule: a read does not verify, a command that exits 0 does, and the refusal says so', async (t) => {
  const strict = await scenario(t, [write, { text: 'done' }, { tools: [{ name: 'read_file', args: { path: 'note.md' } }] }, { text: 'done again' }, { tools: [{ name: 'Bash', args: { command: 'true' } }] }, { text: 'verified' }], { verification: 'run' });
  assert.equal(strict.answer, 'verified');
  assert.equal(strict.provider.requests.length, 6);
  assert.equal(strict.refusals.length, 2);
  assert.match(strict.refusals[0].content, /running a command that exits 0/);
});

test('verification off never blocks a finish on a changed file', async (t) => {
  const result = await scenario(t, [write, { text: 'done' }], { verification: 'off' });
  assert.equal(result.answer, 'done');
  assert.equal(result.provider.requests.length, 2);
  assert.equal(result.refusals.length, 0);
});

test('the host chooses the mode with host.verification', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([write, { text: 'done' }]);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  host.verification = 'off';
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all' });
  t.after(() => session.close());
  assert.equal(await session.prompt('write a note'), 'done');
  assert.equal(provider.requests.length, 2);
});

test('strict mode on a host with no shell falls back to readback instead of refusing forever', async () => {
  const host = { workspace: '/w', fsOp: async () => ({}) };
  const shellless = createRun({ host, verification: 'run', shell: false });
  shellless.observe('write_file', { path: 'a.md' });
  shellless.observe('read_file', { path: '/w/a.md' });
  assert.equal(await shellless.beforeEnd(), '');
  const strict = createRun({ host, verification: 'run', shell: true });
  strict.observe('write_file', { path: 'a.md' });
  strict.observe('read_file', { path: 'a.md' });
  assert.match(await strict.beforeEnd(), /not verified/);
});

test('a successful Bash call verifies by its success, not by a string in its output; a removal is its own proof outside strict mode', async () => {
  const host = { workspace: '/w', fsOp: async () => ({}) };
  const run = createRun({ host });
  run.observe('write_file', { path: 'a.md' });
  run.observe('Bash', { command: 'true' }, 'no envelope at all');
  assert.equal(await run.beforeEnd(), '');
  run.observe('fs_write', { path: 'b.md' });
  run.observe('fs_remove', { path: 'b.md' });
  assert.equal(await run.beforeEnd(), '');
  run.observe('write_file', { path: 'c.md' }, '', true);
  assert.equal(await run.beforeEnd(), '');
});

test('an unknown verification mode is refused at the start of the run', () => {
  assert.deepEqual([...VERIFICATION_MODES], ['run', 'readback', 'off']);
  assert.throws(() => createRun({ host: { workspace: '/w' }, verification: 'sometimes' }), /verification must be one of run, readback, off/);
});
