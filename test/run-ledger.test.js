import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDITOR_PROMPT, createGmSession, createRun, schemaHash, systemPromptFor } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

const sessionFor = async (t, steps) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider(steps);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'code' });
  t.after(() => session.close());
  return { session, provider, root, host };
};

const logOf = (host) => {
  const dir = join(host.sessionDir, 'runs');
  return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
};

test('an open row refuses the finish until the model closes it, and the run log keeps every event in order', async (t) => {
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "return await row_add({ text: 'write the note' });" } }] },
    { text: 'all done' },
    { tools: [{ name: 'run_code', args: { body: "return await row_done({ id: 'row-1' });" } }] },
    { text: 'finished' },
  ];
  const { session, provider, host } = await sessionFor(t, steps);
  assert.equal(await session.prompt('write the note'), 'finished');
  assert.equal(provider.requests.length, 4);
  const notice = provider.requests[2].body.messages.filter((message) => message.role === 'user').at(-1).content;
  assert.match(notice, /Finish is refused: open row row-1 \(write the note\)/);
  const events = logOf(host);
  assert.deepEqual(events.map((event) => event.kind), ['begin', 'row-add', 'step', 'finish-refused', 'row-done', 'step', 'finish']);
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(events.filter((event) => event.kind === 'step').map((event) => event.step), [1, 2]);
  assert.equal(events.at(-1).witness, 'finished');
});

test('a run locks its tool surface and refuses a finish after the surface changes', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-drift' });
  await run.begin('surface-a');
  assert.equal(await run.beforeEnd('surface-a'), '');
  assert.match(await run.beforeEnd('surface-b'), /schema drift/);
  assert.notEqual(schemaHash('surface-a'), schemaHash('surface-b'));
});

test('the run area refuses a finish with an unmarked asset, tdd_clean removes it, and a kept test survives', async (t) => {
  const acceptance = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('adds', () => assert.equal(1 + 1, 2));\n";
  const steps = [
    { tools: [{ name: 'run_code', args: { body: `await tdd_begin({});\nawait tdd_add({ name: 'acceptance.test.mjs', body: ${JSON.stringify(acceptance)}, keep: true });\nawait tdd_add({ name: 'scratch.txt', body: 'temporary' });\nreturn await tdd_run({});` } }] },
    { text: 'answer' },
    { tools: [{ name: 'run_code', args: { body: 'return await tdd_clean({});' } }] },
    { text: 'finished' },
  ];
  const { session, provider, root, host } = await sessionFor(t, steps);
  assert.equal(await session.prompt('acceptance first'), 'finished');
  const run = JSON.parse(toolMessages(provider.requests[1].body)[0].content);
  assert.equal(run.pass, 1);
  assert.equal(run.fail, 0);
  const notice = provider.requests[2].body.messages.filter((message) => message.role === 'user').at(-1).content;
  assert.match(notice, /unmarked asset scratch\.txt/);
  assert.equal(toolMessages(provider.requests[3].body)[1].content, '{"ok":true,"removed":["scratch.txt"]}');
  const [runId] = logOf(host).map((event) => event.run);
  const area = join(root, `.gm-ephemeral-${runId}`);
  assert.equal(existsSync(area), false);
  assert.equal(existsSync(join(root, 'test', 'acceptance.test.mjs')), true);
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^\.gm-ephemeral-\*\/$/m);
});

test('tdd_add with a name outside the rule fails as EINVAL, not as an I/O error', async (t) => {
  const steps = [
    { tools: [{ name: 'run_code', args: { body: "return await tdd_add({ name: 'has spaces in it', body: 'x' });" } }] },
    { text: 'done' },
  ];
  const { session, provider } = await sessionFor(t, steps);
  await session.prompt('add a test');
  const added = JSON.parse(toolMessages(provider.requests[1].body)[0].content);
  assert.deepEqual(added, { ok: false, code: 'EINVAL', error: 'asset name "has spaces in it" must be 1 to 128 letters, digits, ., _ or -' });
});

test('a batch completes its valid items and quarantines the failing one by name', async (t) => {
  const body = "const out = [];\nfor (const path of ['a.txt', 'missing.txt', 'b.txt']) {\n  try { out.push(String(await read_file({ path })).length > 0); } catch (error) { await quarantine({ field: path, reason: String(error.message) }); }\n}\nreturn out;";
  const { session, provider, root, host } = await sessionFor(t, [{ tools: [{ name: 'run_code', args: { body } }] }, { text: 'done' }]);
  writeFileSync(join(root, 'a.txt'), 'A');
  writeFileSync(join(root, 'b.txt'), 'B');
  await session.prompt('check three files');
  assert.deepEqual(JSON.parse(toolMessages(provider.requests[1].body)[0].content), [true, true]);
  assert.deepEqual(logOf(host).filter((event) => event.kind === 'quarantine').map((event) => event.field), ['missing.txt']);
});

test('a tool argument the tool does not take is quarantined by its name', async (t) => {
  const { session, provider, root, host } = await sessionFor(t, [{ tools: [{ name: 'run_code', args: { body: "return await read_file({ path: 'a.txt', bogus: 1 });" } }] }, { text: 'noted' }]);
  writeFileSync(join(root, 'a.txt'), 'A');
  await session.prompt('read with a bad argument');
  assert.match(toolMessages(provider.requests[1].body)[0].content, /does not take argument/);
  assert.deepEqual(logOf(host).filter((event) => event.kind === 'quarantine').map((event) => event.field), ['bogus']);
});

test('housekeeping removes an empty test area and logs it; the audit prompt is added only when the host asks', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-house' });
  await run.begin();
  await run.beginAssets();
  await run.addAsset({ name: 'tmp.txt', body: 'x' });
  assert.deepEqual(await run.cleanAssets(), ['tmp.txt']);
  assert.equal(await run.housekeep(), true);
  assert.equal(existsSync(join(root, '.gm-ephemeral-run-house')), false);
  assert.deepEqual(logOf(host).map((event) => event.kind), ['begin', 'asset-begin', 'asset-add', 'asset-clean', 'housekeep']);
  assert.match(systemPromptFor({}), /Audit discipline/);
  assert.doesNotMatch(systemPromptFor({ auditor: false }), /Audit discipline/);
  assert.match(systemPromptFor({ auditor: true }), /# Audit discipline/);
  assert.ok(AUDITOR_PROMPT.includes('quarantine'));
});

test('the run verbs answer ok: true with their fields, and a failing tdd_run answers ok: false with an error naming the file', async (t) => {
  const red = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('red', () => assert.equal(1, 2));\n";
  const body = `await tdd_begin({});\nconst added = await tdd_add({ name: 'red.test.mjs', body: ${JSON.stringify(red)} });\nconst row = await row_add({ text: 'prove it' });\nconst run = await tdd_run({});\nconst listed = await rows({});\nawait row_done({ id: row.id });\nconst cleaned = await tdd_clean({});\nreturn { added: added.ok, row, run: { ok: run.ok, error: run.error }, listed, cleaned };`;
  const { session, provider } = await sessionFor(t, [{ tools: [{ name: 'run_code', args: { body } }] }, { text: 'done' }]);
  await session.prompt('red first');
  const value = JSON.parse(toolMessages(provider.requests[1].body)[0].content);
  assert.equal(value.added, true);
  assert.deepEqual(value.row, { ok: true, id: 'row-1', text: 'prove it' });
  assert.deepEqual(value.run, { ok: false, error: '1 of 1 test files failed: red.test.mjs' });
  assert.deepEqual(value.listed, { ok: true, rows: [{ id: 'row-1', text: 'prove it', done: false }] });
  assert.deepEqual(value.cleaned, { ok: true, removed: ['red.test.mjs'] });
});

test('a write inside the test area never needs the changed-file check, and a write outside it still does', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-area-write' });
  await run.begin();
  await run.addAsset({ name: 'a.test.mjs', body: "import test from 'node:test';\ntest('a', () => {});\n", keep: true });
  run.observe('write_file', { path: '.gm-ephemeral-run-area-write/.manifest.json' });
  run.observe('fs_write', { path: join(root, '.gm-ephemeral-run-area-write', 'a.test.mjs') });
  assert.deepEqual(await run.beforeEnd(), '');
  run.observe('edit_file', { path: 'src/x.js' });
  assert.match(await run.beforeEnd(), /changed file not verified after its last write: src\/x\.js/);
});

test('the area tdd_begin creates is still there in the next step, and an area emptied by tdd_clean is removed after its step', async (t) => {
  const listArea = "return (await fs_readdir({ path: '.' })).entries.map((entry) => entry.name).filter((name) => name.startsWith('.gm-ephemeral-')).length;";
  const steps = [
    { tools: [{ name: 'run_code', args: { body: 'return (await tdd_begin()).ok;' } }] },
    { tools: [{ name: 'run_code', args: { body: listArea } }] },
    { tools: [{ name: 'run_code', args: { body: "await tdd_add({ name: 'scratch.txt', body: 'x' }); return await tdd_clean();" } }] },
    { tools: [{ name: 'run_code', args: { body: listArea } }] },
    { text: 'done' },
  ];
  const { session, provider, host } = await sessionFor(t, steps);
  await session.prompt('use the area');
  assert.equal(toolMessages(provider.requests[2].body).at(-1).content, '1');
  assert.equal(toolMessages(provider.requests[4].body).at(-1).content, '0');
  assert.deepEqual(logOf(host).filter((event) => event.kind === 'housekeep').length, 1);
});
