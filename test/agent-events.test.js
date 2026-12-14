import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGmSession } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, startProviderServer, toolMessages } from '../src/testing/fake-provider.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-agent-events-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

test('a session subscribes to a source with events_on, and the notify action reaches the session when the source fires', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await events_on({ source: 'tool-failure', action: { type: 'notify', message: 'a tool failed' } });" } }] },
    { text: 'subscribed' },
    { tools: [{ name: 'run_code', args: { body: "return await read_file({ path: 'missing.txt' });" } }] },
    { text: 'failed as expected' },
  ]);
  const notes = [];
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, onEvent: (event) => event.type === 'notification' && notes.push(event.text) });
  t.after(() => session.close());
  assert.equal(await session.prompt('watch for failures'), 'subscribed');
  assert.equal(await session.prompt('read a missing file'), 'failed as expected');
  assert.deepEqual(notes, ['a tool failed']);
  const listed = await session.events.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].fired, 1);
  assert.ok(existsSync(join(host.sessionDir, 'events.json')));
});

test('an unknown source is refused with the registered names, and a turn-end subscription fires after each turn', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await events_on({ source: 'nowhere', action: { type: 'notify', message: 'x' } });" } }] },
    { text: 'refused' },
    { tools: [{ name: 'run_code', args: { body: "return await events_on({ source: 'turn-end', action: { type: 'notify', message: 'turn over' } });" } }] },
    { text: 'subscribed' },
    { text: 'second' },
  ]);
  const notes = [];
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, onEvent: (event) => event.type === 'notification' && notes.push(event.text) });
  t.after(() => session.close());
  await session.prompt('bad source');
  assert.match(toolMessages(provider.requests[1].body)[0].content, /unknown source .*nowhere.*registered sources: timer, idle, turn-end, tool-failure/);
  assert.deepEqual(notes, []);
  await session.prompt('subscribe to turn ends');
  assert.deepEqual(notes, ['turn over']);
  await session.prompt('after a turn');
  assert.deepEqual(notes, ['turn over', 'turn over']);
});

test('a host registers its own source, and the instructions list it with its fields and example', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([{ text: 'listed' }]);
  const source = { name: 'tab-title', description: 'A browser tab title changed.', fields: { value: { type: 'string', description: 'the new title' } }, example: 'events_on({ source: "tab-title", filter: { value: "Marrow" }, action: { type: "prompt", prompt: "read the tab" } })' };
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, eventSources: [source] });
  t.after(() => session.close());
  await session.prompt('what can you watch');
  const system = provider.requests[0].body.messages[0].content;
  assert.match(system, /# Event sources/);
  assert.match(system, /- tab-title: A browser tab title changed\. Fields: value \(string: the new title\)\./);
  assert.ok(system.includes(source.example));
  assert.match(system, /- turn-end: The agent finished a turn\./);
});

test('a Node CLI run schedules a follow-up with events_on and the follow-up reaches the model in the same turn', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-cli-events-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  writeFileSync(join(dir, 'keys.env'), 'OPENROUTER_API_KEY="cli-secret"\n');
  const server = await startProviderServer([
    { tools: [{ name: 'run_code', args: { body: "await events_on({ source: 'timer', at: new Date(Date.now() + 1000).toISOString(), action: { type: 'prompt', prompt: 'follow up now' } });\nawait new Promise((done) => setTimeout(done, 2500));\nreturn 'waited';" } }] },
    { text: 'finished' },
  ]);
  t.after(() => server.close());
  const { stdout } = await run(process.execPath, [BIN, '--env-file', join(dir, 'keys.env'), '--base-url', server.url, '-m', 'fake/model', '--scope', 'full', '-p', 'schedule a follow-up and wait for it'], { cwd: dir, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') } });
  assert.equal(stdout, 'finished\n');
  const followUp = server.requests[1].body.messages.filter((message) => message.role === 'user').at(-1).content;
  assert.match(followUp, /<scheduled-follow-up job="ev-[^"]+" reason="interval">/);
  assert.match(followUp, /follow up now/);
});
