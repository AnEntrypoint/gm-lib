import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession, createRun, systemPromptFor } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { createNodeRunCode } from '../src/node/run-code.js';
import { pageHostDefaults } from '../src/browser/core.js';
import { fakeSettings, scriptedProvider } from '../src/testing/fake-provider.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-decision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

test('every host runs the audit prompt by default; host.auditor false turns it off', (t) => {
  const { root, home } = sandbox(t);
  assert.match(systemPromptFor({ workspace: root, environmentPrompt: 'x' }), /# Audit discipline/);
  assert.match(systemPromptFor(createNodeHost({ root, home })), /# Audit discipline/);
  assert.match(systemPromptFor(pageHostDefaults()), /# Audit discipline/);
  assert.doesNotMatch(systemPromptFor({ auditor: false, environmentPrompt: 'x' }), /Audit discipline/);
  assert.doesNotMatch(systemPromptFor(createNodeHost({ root, home, auditor: false })), /Audit discipline/);
});

test('a session on the Node host sends the audit prompt in its system message', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([{ text: 'ok' }]);
  const session = await createGmSession({ host: createNodeHost({ root, home, fetch: provider.fetch }), settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  await session.prompt('hello');
  assert.match(provider.requests[0].body.messages[0].content, /# Audit discipline/);
});

test('run_code bodies call verbs as plain functions in scope, with no gm namespace and call() for any name', async (t) => {
  const { root } = sandbox(t);
  const run = createNodeRunCode(root);
  const dispatch = async (name, args) => ({ name, args });
  const cjs = await run({ body: 'return [typeof gm, typeof read_file, await read_file({ path: "x" }), await call("my-tool", { a: 1 })];', format: 'cjs', names: ['read_file', 'my-tool', 'verbs'] }, dispatch);
  assert.equal(cjs.ok, true);
  assert.deepEqual(cjs.value, ['undefined', 'function', { name: 'read_file', args: { path: 'x' } }, { name: 'my-tool', args: { a: 1 } }]);
  const esm = await run({ body: 'import { basename } from "node:path";\nreturn [typeof read_file, (await read_file({ path: "y" })).args.path, basename("/a/b")];', format: 'esm', names: ['read_file'] }, dispatch);
  assert.equal(esm.ok, true);
  assert.deepEqual(esm.value, ['function', 'y', 'b']);
  assert.equal(typeof globalThis.read_file, 'undefined');
});

test('finish moves a kept passing test into test/, and removes a kept failing test and any kept non-test asset', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-settle' });
  await run.begin();
  await run.beginAssets();
  await run.addAsset({ name: 'ok.test.mjs', body: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(2, 2));\n", keep: true });
  await run.addAsset({ name: 'bad.test.mjs', body: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('bad', () => assert.equal(2, 3));\n", keep: true });
  await run.addAsset({ name: 'note.txt', body: 'kept but not a test', keep: true });
  const ran = await run.runAssets();
  assert.deepEqual(ran.passing, ['ok.test.mjs']);
  const finished = await run.finish('settled');
  assert.equal(finished.finished, true);
  assert.equal(existsSync(join(root, 'test', 'ok.test.mjs')), true);
  assert.equal(existsSync(join(root, '.gm-ephemeral-run-settle')), false);
  assert.equal(existsSync(join(root, 'test', 'bad.test.mjs')), false);
  const runDir = join(host.sessionDir, 'runs');
  const settle = readdirSync(runDir).flatMap((file) => readFileSync(join(runDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line))).find((event) => event.kind === 'settle');
  assert.deepEqual(settle.removed.sort(), ['bad.test.mjs', 'note.txt']);
  assert.equal(settle.moved.length, 1);
});

test('the test area sits beside test/, so a bare node --test skips it and a kept test moves into test/ unchanged', async (t) => {
  const { root, home } = sandbox(t);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'two.js'), 'export const two = 2;\n');
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-imports' });
  await run.begin();
  await run.addAsset({ name: 'two.test.mjs', body: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { two } from '../src/two.js';\nconst dynamic = await import(\"../src/two.js\");\ntest('two', () => assert.equal(two + dynamic.two, 4));\n", keep: true });
  assert.deepEqual((await run.runAssets()).passing, ['two.test.mjs']);
  const bare = await host.bash('env -u NODE_TEST_CONTEXT node --test');
  assert.doesNotMatch(bare.output, /two/);
  assert.match(bare.output, /tests 0/);
  await run.finish('settled');
  const moved = join(root, 'test', 'two.test.mjs');
  assert.match(readFileSync(moved, 'utf8'), /from '\.\.\/src\/two\.js';\nconst dynamic = await import\("\.\.\/src\/two\.js"\)/);
  const after = await host.bash('env -u NODE_TEST_CONTEXT node --test');
  assert.equal(after.exitCode, 0);
  assert.match(after.output, /pass 1/);
  const runDir = join(host.sessionDir, 'runs');
  const settle = readdirSync(runDir).flatMap((file) => readFileSync(join(runDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line))).find((event) => event.kind === 'settle');
  assert.deepEqual(settle.moved.map((path) => path.replaceAll('\\', '/')), [moved.replaceAll('\\', '/')]);
  assert.equal('rewritten' in settle, false);
});

test('finish stops a process a run spawned that is still alive, by its pid', { skip: process.platform === 'win32' && 'POSIX process groups and $! pids' }, async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const run = createRun({ host, id: 'run-orphan' });
  await run.begin();
  const pid = Number((await host.bash('sleep 30 & echo $!')).output.trim());
  assert.ok(pid > 0);
  assert.equal(process.kill(pid, 0), true);
  await run.finish('stopped');
  const runDir = join(host.sessionDir, 'runs');
  const events = readdirSync(runDir).flatMap((file) => readFileSync(join(runDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
  assert.equal(events.filter((event) => event.kind === 'orphan-stopped').length, 1);
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      process.kill(pid, 0);
      await new Promise((done) => setTimeout(done, 100));
    } catch {
      return;
    }
  }
  assert.fail('the orphan is still alive');
});

const verifiedScenario = async (t, writeStep, checkStep) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([writeStep, { text: 'done' }, checkStep, { text: 'verified' }]);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, surface: 'all' });
  t.after(() => session.close());
  const answer = await session.prompt('write a note');
  return { answer, provider, root };
};

test('finish is refused while a changed file has no green check after its last write, on either write route', async (t) => {
  const top = await verifiedScenario(t, { tools: [{ name: 'write_file', args: { path: 'note.txt', content: 'x' } }] }, { tools: [{ name: 'Bash', args: { command: 'true' } }] });
  assert.equal(top.answer, 'verified');
  assert.equal(top.provider.requests.length, 4);
  assert.match(top.provider.requests[2].body.messages.filter((message) => message.role === 'user').at(-1).content, /changed file not verified after its last write: note\.txt/);
  const verb = await verifiedScenario(t, { tools: [{ name: 'run_code', args: { body: "return await write_file({ path: 'n.txt', content: 'x' });" } }] }, { tools: [{ name: 'run_code', args: { body: "return await Bash({ command: 'true' });" } }] });
  assert.equal(verb.answer, 'verified');
  assert.match(verb.provider.requests[2].body.messages.filter((message) => message.role === 'user').at(-1).content, /changed file not verified after its last write: n\.txt/);
});

test('tdd_run names each failing file with the tail of its output, so an import error is visible', async (t) => {
  const { root, home } = sandbox(t);
  const run = createRun({ host: createNodeHost({ root, home }), id: 'run-failures' });
  await run.begin();
  await run.addAsset({ name: 'ok.test.mjs', body: "import test from 'node:test';\ntest('ok', () => {});\n" });
  await run.addAsset({ name: 'broken.test.mjs', body: "import { parse } from '../src/missing-module.js';\nimport test from 'node:test';\ntest('uses parse', () => parse());\n" });
  const ran = await run.runAssets();
  assert.equal(ran.ok, false);
  assert.deepEqual(ran.passing, ['ok.test.mjs']);
  assert.deepEqual(ran.failures.map((failure) => failure.file), ['broken.test.mjs']);
  assert.match(ran.failures[0].output, /missing-module\.js/);
  await run.cleanAssets();
});
