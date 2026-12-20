import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGmSession } from '../src/index.js';
import { createNodeHost, nodeSessionDir } from '../src/node/index.js';
import { createSuperagent, createSuperagentTools } from '../src/node/superagent.js';
import { PEER_NAME, SUPERAGENT_TOOLS, createSuperagentTools as portableTools } from '../src/index.js';
import { fakeSettings, scriptedProvider, sseFor, startProviderServer } from '../src/testing/fake-provider.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));
const SRC = fileURLToPath(new URL('../src', import.meta.url));

const fixture = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-super-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const home = join(dir, 'home');
  const project = join(dir, 'alpha');
  const ws = join(dir, 'ws');
  mkdirSync(home);
  mkdirSync(project);
  mkdirSync(ws);
  writeFileSync(join(project, 'AGENTS.md'), '# alpha\n');
  return { dir, home, project, ws, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, GM_GATE_SLOTS: '1', OPENROUTER_API_KEY: 'k', GM_MODEL: 'fake/model' } };
};

const sa = (args, env, cwd) => run(process.execPath, [BIN, 'superagent', ...args], { cwd, env }).then(
  (result) => ({ code: 0, stdout: result.stdout, stderr: result.stderr }),
  (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
);

test('resuming a saved session that is missing is refused, and no fresh session is started', async (t) => {
  const fx = fixture(t);
  const provider = scriptedProvider([{ text: 'unused' }]);
  const host = createNodeHost({ root: fx.project, home: fx.home, fetch: provider.fetch });
  await assert.rejects(createGmSession({ host, settings: fakeSettings(), interactive: false, resume: 'peer-missing-1' }), /refusing a fresh start/);
  assert.equal(provider.requests.length, 0);
});

test('a peer keeps its conversation across turns, and a lost saved session is refused without a fresh start', async (t) => {
  const fx = fixture(t);
  const server = await startProviderServer([{ text: 'first answer' }, { text: 'second answer' }]);
  t.after(() => server.close());
  const env = { ...fx.env, GM_BASE_URL: server.url };
  assert.equal((await sa(['start', 'alpha', fx.project], env, fx.ws)).code, 0);
  const first = await sa(['instruct', 'alpha', 'first', 'prompt'], env, fx.ws);
  assert.equal(first.code, 0);
  assert.equal(first.stdout, 'first answer\n');
  const second = await sa(['instruct', 'alpha', 'second', 'prompt'], env, fx.ws);
  assert.equal(second.stdout, 'second answer\n');
  assert.deepEqual(server.requests[1].body.messages.filter((message) => message.role === 'user').map((message) => message.content.split('\n')[0]), ['first prompt', 'second prompt']);
  assert.deepEqual(server.requests[0].body.tools.map((tool) => tool.function.name), ['run_code']);
  const journal = (await sa(['journal', 'alpha'], env, fx.ws)).stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(journal.map((entry) => entry.kind), ['start', 'instruct', 'turn', 'resume', 'instruct', 'turn']);
  assert.deepEqual(journal.filter((entry) => entry.kind === 'instruct').map((entry) => entry.prompt), ['first prompt', 'second prompt']);
  const registry = JSON.parse(readFileSync(join(fx.home, '.gm', 'superagent', 'peers.json'), 'utf8'));
  rmSync(join(nodeSessionDir(fx.project, fx.home), `${registry.alpha.session}.json`));
  const lost = await sa(['instruct', 'alpha', 'third', 'prompt'], env, fx.ws);
  assert.equal(lost.code, 4);
  assert.match(lost.stderr, /missing; refusing a fresh start/);
  assert.equal(server.requests.length, 2);
  const status = JSON.parse((await sa(['status', 'alpha'], env, fx.ws)).stdout);
  assert.equal(status.sessionSaved, false);
  assert.equal(status.turns, 2);
});

test('the root scope offers only the superagent tools, and the orchestrate rules are its system prompt', async (t) => {
  const fx = fixture(t);
  const superagent = createSuperagent({ root: fx.ws, home: fx.home, env: fx.env });
  const provider = scriptedProvider([{ text: 'ready' }]);
  const host = createNodeHost({ root: fx.ws, home: fx.home, fetch: provider.fetch, superagentTools: () => createSuperagentTools(superagent) });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, scope: 'superagent' });
  t.after(() => session.close());
  assert.deepEqual([...session.offered()].sort(), ['cycle', 'instruct', 'journal', 'list_projects', 'start', 'status', 'stop']);
  await session.prompt('hello');
  assert.match(provider.requests[0].body.messages[0].content, /# Orchestrate/);
});

test('cycle reads the peers, the gate, the queue files and the decisions in one call', async (t) => {
  const fx = fixture(t);
  mkdirSync(join(fx.ws, 'specs', 'queue'), { recursive: true });
  writeFileSync(join(fx.ws, 'specs', 'queue', 'alpha.md'), '1. write the note\n2. verify it\na note that is not an item\n');
  writeFileSync(join(fx.ws, 'specs', 'decisions.md'), '- D1 2026-12-13 pick a model | options: a, b | recommended: a | blocks: alpha\n');
  assert.equal((await sa(['start', 'alpha', fx.project], fx.env, fx.ws)).code, 0);
  const cycle = JSON.parse((await sa(['cycle'], fx.env, fx.ws)).stdout);
  assert.deepEqual(cycle.queues, { alpha: 2 });
  assert.equal(cycle.decisions.length, 1);
  assert.equal(cycle.peers[0].name, 'alpha');
  assert.ok(cycle.host.freeMb > 0);
});

test('watch wakes on the first finished turn of any peer', async (t) => {
  const fx = fixture(t);
  assert.equal((await sa(['start', 'alpha', fx.project], fx.env, fx.ws)).code, 0);
  const watching = sa(['watch', '--timeout', '15000'], fx.env, fx.ws);
  await new Promise((done) => setTimeout(done, 1500));
  appendFileSync(join(fx.home, '.gm', 'superagent', 'journal', 'alpha.jsonl'), `${JSON.stringify({ at: 'now', kind: 'turn', name: 'alpha', exitCode: 0, text: 'done' })}\n`);
  const woke = JSON.parse((await watching).stdout);
  assert.equal(woke.name, 'alpha');
  assert.equal(woke.kind, 'turn');
  assert.equal(woke.exitCode, 0);
});

test('house removes a stale busy lock and a day-old gate result, and reports each one', async (t) => {
  const fx = fixture(t);
  const busy = join(fx.home, '.gm', 'superagent', 'busy');
  mkdirSync(busy, { recursive: true });
  writeFileSync(join(busy, 'gamma.json'), JSON.stringify({ pid: 2147483646, startedAt: 'x' }));
  const results = join(fx.home, '.gm', 'gate', 'results');
  mkdirSync(results, { recursive: true });
  const old = join(results, 'proj-old.log');
  writeFileSync(old, 'x');
  const aged = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(old, aged, aged);
  const fresh = join(results, 'proj-new.log');
  writeFileSync(fresh, 'y');
  const house = JSON.parse((await sa(['house'], fx.env, fx.ws)).stdout);
  assert.deepEqual(house.removed.sort(), ['gate result proj-old.log', 'stale busy lock gamma.json']);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(fresh), true);
  assert.equal(existsSync(join(busy, 'gamma.json')), false);
});

test('a dispatch cycle runs through the native superagent alone: the root reads the cycle, instructs a peer, and reports its answer', async (t) => {
  const fx = fixture(t);
  const server = await startProviderServer([
    { tools: [{ name: 'cycle', args: {} }] },
    { tools: [{ name: 'instruct', args: { name: 'alpha', prompt: 'do the next item' } }] },
    { text: 'peer finished the item' },
    { text: 'dispatch done: alpha answered' },
  ]);
  t.after(() => server.close());
  const env = { ...fx.env, GM_BASE_URL: server.url };
  assert.equal((await sa(['start', 'alpha', fx.project], env, fx.ws)).code, 0);
  const superagent = createSuperagent({ root: fx.ws, home: fx.home, env });
  const host = createNodeHost({ root: fx.ws, home: fx.home, superagentTools: () => createSuperagentTools(superagent) });
  const session = await createGmSession({ host, settings: fakeSettings({ baseUrl: server.url, apiKey: 'k' }), interactive: false, scope: 'superagent' });
  t.after(() => session.close());
  assert.equal(await session.prompt('dispatch the peers'), 'dispatch done: alpha answered');
  assert.equal(server.requests.length, 4);
  assert.ok(server.requests[2].body.messages.some((message) => message.role === 'user' && message.content === 'do the next item'));
  assert.match(JSON.stringify(server.requests[3].body.messages), /peer finished the item/);
});

test('nothing under src names the hyperagent project', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/hyperagent/i.test(readFileSync(path, 'utf8'))) offenders.push(relative(SRC, path));
    }
  };
  walk(SRC);
  assert.deepEqual(offenders, []);
});

test('reconcile lists decisions cited but missing, waiting ones, and ledger lines nothing cites', async (t) => {
  const fx = fixture(t);
  mkdirSync(join(fx.ws, 'specs', 'queue'), { recursive: true });
  writeFileSync(join(fx.ws, 'specs', 'queue', 'alpha.md'), '1. wait for D2 before the release\n2. D9 decides the layout\n');
  writeFileSync(join(fx.ws, 'specs', 'decisions.md'), '- D1 2026-12-13 unused question | options: a | recommended: a | blocks: none\n- D2 2026-12-13 release timing | options: a, b | recommended: a | blocks: alpha\n');
  const reconciled = JSON.parse((await sa(['reconcile'], fx.env, fx.ws)).stdout);
  assert.deepEqual(reconciled.missingFromLedger, [{ decision: 'D9', cited: ['alpha.md'] }]);
  assert.deepEqual(reconciled.waiting, [{ decision: 'D2', cited: ['alpha.md'] }]);
  assert.deepEqual(reconciled.unreferenced, ['D1']);
});

test('the superagent tool table is portable: names, schemas and a backend of any kind', async () => {
  assert.equal(createSuperagentTools, portableTools);
  assert.deepEqual(SUPERAGENT_TOOLS.map((tool) => tool.name), ['list_projects', 'start', 'cycle', 'stop', 'status', 'instruct', 'journal']);
  assert.ok(PEER_NAME.test('alpha-1'));
  assert.ok(!PEER_NAME.test('Alpha'));
  const calls = [];
  const backend = Object.fromEntries(['list', 'start', 'cycle', 'stop', 'status', 'instruct', 'journal'].map((verb) => [verb, async (...args) => { calls.push([verb, ...args]); return verb; }]));
  const tools = portableTools(backend);
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.instruct.inputSchema.required, ['name', 'prompt']);
  assert.equal(byName.journal.readOnly, true);
  await byName.start.execute({ name: 'a', dir: '/x' });
  await byName.instruct.execute({ name: 'a', prompt: 'p' });
  await byName.journal.execute({ name: 'a' });
  assert.deepEqual(calls, [['start', 'a', '/x'], ['instruct', 'a', 'p'], ['journal', 'a', 10]]);
});

test('a long peer reply keeps every multi-byte character across the pipe chunks', async (t) => {
  const fx = fixture(t);
  const long = '€'.repeat(50000);
  const server = await startProviderServer([{ text: long }]);
  t.after(() => server.close());
  const env = { ...fx.env, GM_BASE_URL: server.url };
  createSuperagent({ root: fx.ws, home: fx.home, env }).start('alpha', fx.project);
  const reply = await createSuperagent({ root: fx.ws, home: fx.home, env }).instruct('alpha', 'long');
  assert.equal(reply.exitCode, 0);
  assert.ok(!reply.text.includes('\ufffd'));
  assert.equal(reply.text, long);
});

test('watch and journal refuse a timeout or count that is not a whole number, and journal 0 lists nothing', async (t) => {
  const fx = fixture(t);
  assert.equal((await sa(['start', 'alpha', fx.project], fx.env, fx.ws)).code, 0);
  const watch = await sa(['watch', '--timeout', 'later'], fx.env, fx.ws);
  assert.equal(watch.code, 2);
  assert.match(watch.stderr, /--timeout must be a whole number; got "later"/);
  assert.equal((await sa(['journal', 'alpha', 'all'], fx.env, fx.ws)).code, 2);
  assert.equal((await sa(['journal', 'alpha', '0'], fx.env, fx.ws)).stdout, '');
  assert.match((await sa(['journal', 'alpha', '1'], fx.env, fx.ws)).stdout, /"kind":"start"/);
});

test('instructs that race from separate processes run one turn; the others are refused as busy', async (t) => {
  const fx = fixture(t);
  let hits = 0;
  const server = createServer(async (request, response) => {
    for await (const part of request) void part;
    hits += 1;
    await new Promise((done) => setTimeout(done, 800));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(sseFor({ text: 'one turn' }, 0));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const env = { ...fx.env, GM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
  assert.equal((await sa(['start', 'alpha', fx.project], env, fx.ws)).code, 0);
  const codes = (await Promise.all([1, 2, 3].map((index) => sa(['instruct', 'alpha', `prompt ${index}`], env, fx.ws)))).map((result) => result.code).sort();
  assert.deepEqual(codes, [0, 3, 3]);
  assert.equal(hits, 1);
});

test('house keeps a day-old ticket that is still running and its result, and prunes one whose process is gone', async (t) => {
  const fx = fixture(t);
  const gate = join(fx.home, '.gm', 'gate');
  mkdirSync(join(gate, 'tickets'), { recursive: true });
  mkdirSync(join(gate, 'results'), { recursive: true });
  const aged = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  for (const [id, pid] of [['proj-live-1', process.pid], ['proj-dead-1', 2147483646]]) {
    writeFileSync(join(gate, 'tickets', `${id}.json`), JSON.stringify({ id, status: 'running', pid }));
    writeFileSync(join(gate, 'results', `${id}.log`), 'output');
    utimesSync(join(gate, 'tickets', `${id}.json`), aged, aged);
    utimesSync(join(gate, 'results', `${id}.log`), aged, aged);
  }
  const house = JSON.parse((await sa(['house'], fx.env, fx.ws)).stdout);
  assert.deepEqual(house.removed.sort(), ['gate result proj-dead-1.log', 'gate ticket proj-dead-1.json']);
  assert.equal(existsSync(join(gate, 'tickets', 'proj-live-1.json')), true);
  assert.equal(existsSync(join(gate, 'results', 'proj-live-1.log')), true);
});

test('an interrupted instruct stops the peer turn and journals it', { skip: process.platform === 'win32' && 'a signal sent to a Windows process cannot be caught' }, async (t) => {
  const fx = fixture(t);
  const server = createServer(async (request, response) => {
    for await (const part of request) void part;
    await new Promise((done) => setTimeout(done, 20000));
    response.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  server.unref();
  const env = { ...fx.env, GM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
  assert.equal((await sa(['start', 'alpha', fx.project], env, fx.ws)).code, 0);
  const child = spawn(process.execPath, [BIN, 'superagent', 'instruct', 'alpha', 'wait'], { cwd: fx.ws, env });
  const exited = new Promise((done) => child.on('close', done));
  const busy = join(fx.home, '.gm', 'superagent', 'busy', 'alpha.json');
  while (!existsSync(busy)) await new Promise((done) => setTimeout(done, 50));
  const { pid } = JSON.parse(readFileSync(busy, 'utf8'));
  child.kill('SIGINT');
  assert.notEqual(await exited, 0);
  const kinds = (await sa(['journal', 'alpha'], env, fx.ws)).stdout.trim().split('\n').map((line) => JSON.parse(line).kind);
  assert.deepEqual(kinds.slice(-2), ['stop', 'turn']);
  assert.throws(() => process.kill(pid, 0));
});

test('list_projects names the workspace and the folder the project names are in, and the root is told to start a peer on its workspace for unnamed work', async (t) => {
  const fx = fixture(t);
  const listed = createSuperagent({ root: fx.ws, home: fx.home, env: fx.env }).list();
  assert.deepEqual(listed, { workspace: fx.ws, projectsDir: join(fx.ws, '..'), peers: [], projects: ['alpha'] });
  const provider = scriptedProvider([{ text: 'ready' }]);
  const host = createNodeHost({ root: fx.ws, home: fx.home, fetch: provider.fetch, superagentTools: () => createSuperagentTools(createSuperagent({ root: fx.ws, home: fx.home, env: fx.env })) });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, scope: 'superagent' });
  t.after(() => session.close());
  await session.prompt('hello');
  assert.ok(provider.requests[0].body.messages[0].content.includes(`A task that names no project is about this workspace: start a peer on \`${fx.ws}\` for it.`));
});
