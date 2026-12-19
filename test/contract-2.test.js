import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodeFs from 'node:fs';
import * as nodePath from 'node:path';
import { join } from 'node:path';
import { createGmEngine, createGmSession, defineTool, onGmStatus } from '../src/index.js';
import { createFsOps } from '../src/library.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const read = (ran) => defineTool('read', 'read a file', { path: { type: 'string' }, lines: { type: 'integer' } }, ['path'], async () => {
  ran.count += 1;
  return 'contents';
}, { idempotent: true });

const drain = async (turn) => {
  for await (const event of turn) void event;
  return turn.result;
};

test('a call that breaks its tool schema is refused before the tool runs, and names each field', async () => {
  const ran = { count: 0 };
  const provider = scriptedProvider([{ tools: [{ name: 'read', args: { path: 5, lines: 'many' } }] }, { tools: [{ name: 'read', args: {} }] }, { text: 'done' }]);
  const engine = createGmEngine({ model: 'fake/model', provider: { name: 'fake', baseUrl: 'https://fake.invalid/v1' }, apiKey: 'k', tools: [read(ran)], fetch: provider.fetch });
  await drain(engine.prompt('go'));
  assert.equal(ran.count, 0);
  assert.match(toolMessages(provider.requests[1].body)[0].content, /field "path" must be a string; field "lines" must be an integer/);
  assert.match(toolMessages(provider.requests[2].body)[1].content, /field "path" is required/);
});

test('an invalid argument is quarantined by field name in the run log, and a valid call still runs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-schema-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  const ran = { count: 0 };
  const provider = scriptedProvider([{ tools: [{ name: 'read', args: { path: 5 } }] }, { tools: [{ name: 'read', args: { path: 'a.txt' } }] }, { text: 'done' }]);
  const host = createNodeHost({ root: join(dir, 'ws'), home: join(dir, 'home'), fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all', extraTools: [read(ran)] });
  t.after(() => session.close());
  await session.prompt('read it');
  assert.equal(ran.count, 1);
  const runDir = join(host.sessionDir, 'runs');
  const events = readdirSync(runDir).flatMap((file) => readFileSync(join(runDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
  assert.deepEqual(events.filter((event) => event.kind === 'quarantine').map((event) => event.field), ['path']);
  assert.ok(existsSync(runDir));
});

test('streamed tool arguments show as activity while they arrive', async (t) => {
  const provider = scriptedProvider([{ tools: [{ name: 'echo', args: { word: 'hi' } }] }, { text: 'done' }]);
  const echo = defineTool('echo', 'echo', { word: { type: 'string' } }, ['word'], async ({ word }) => word, { idempotent: true });
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-activity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  const seen = [];
  const off = onGmStatus((status) => seen.push(status.activity));
  t.after(off);
  const host = createNodeHost({ root: join(dir, 'ws'), home: join(dir, 'home'), fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all', extraTools: [echo] });
  t.after(() => session.close());
  await session.prompt('echo it');
  assert.ok(seen.includes('writing echo'));
});

test('edit_file takes the gm names old, new and replaceAll as aliases', async (t) => {
  const { createFileTools } = await import('../src/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-alias-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const { createNodeHost } = await import('../src/node/index.js');
  const host = createNodeHost({ root: dir, home: dir });
  const edit = createFileTools(host).find((tool) => tool.name === 'edit_file');
  writeFileSync(join(dir, 'note.txt'), 'alpha beta beta');
  await edit.execute({ path: 'note.txt', old: 'beta', new: 'gamma', replaceAll: true }, {});
  assert.equal(readFileSync(join(dir, 'note.txt'), 'utf8'), 'alpha gamma gamma');
  await assert.rejects(edit.execute({ path: 'note.txt', new: 'x' }, {}), /old_string/);
});

test('the unchanged-read note is kept per conversation, so a subagent reading what its parent read gets the content', async (t) => {
  const { createFileTools } = await import('../src/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const { createNodeHost } = await import('../src/node/index.js');
  const read = createFileTools(createNodeHost({ root: dir, home: dir })).find((tool) => tool.name === 'read_file');
  writeFileSync(join(dir, 'note.txt'), 'alpha');
  assert.match(await read.execute({ path: 'note.txt' }, { sessionId: 'parent', step: 1 }), /alpha/);
  assert.match(await read.execute({ path: 'note.txt' }, { sessionId: 'parent', step: 2 }), /unchanged since your last read/);
  assert.match(await read.execute({ path: 'note.txt' }, { sessionId: 'child', step: 1 }), /alpha/);
});

test('a capped read takes only the head of a large file from disk, never the whole file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-head-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'big.log'), 'a'.repeat(10 * 1024 * 1024 + 5));
  writeFileSync(join(dir, 'small.txt'), 'hello\n');
  const fsOp = createFsOps({ ...nodeFs, readFileSync: (path) => { throw new Error(`whole-file read of ${path}`); } }, { root: dir, path: nodePath });
  const big = fsOp({ op: 'read', path: 'big.log' });
  assert.equal(big.capped, true);
  assert.equal(big.size, 10 * 1024 * 1024 + 5);
  assert.equal(big.text.length, 10 * 1024 * 1024);
  assert.deepEqual({ ...fsOp({ op: 'read', path: 'small.txt' }), mtimeMs: 0, path: '' }, { path: '', text: 'hello\n', size: 6, mtimeMs: 0, binary: false, capped: false });
  assert.deepEqual([fsOp({ op: 'read', path: 'small.txt', maxBytes: 3 })].map(({ text, capped }) => [text, capped]), [['hel', true]]);
});
