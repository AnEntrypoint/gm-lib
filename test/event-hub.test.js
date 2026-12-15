import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createEventHub, createGmSession } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, startProviderServer } from '../src/testing/fake-provider.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/gm.js', import.meta.url));

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-hub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  mkdirSync(join(dir, 'sessions'));
  return { dir, root: join(dir, 'ws'), home: join(dir, 'home'), sessionDir: join(dir, 'sessions') };
};

const TERMINAL = { name: 'terminal-exit', description: 'A terminal in the host exited.', fields: { code: { type: 'number', description: 'exit code' } }, example: 'events_on({ source: "terminal-exit", filter: { code: 1 }, action: { type: "prompt", prompt: "read the terminal output" } })' };

const gated = (provider) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  return { fetch: async (...args) => (await gate, provider.fetch(...args)), release };
};

const hostOn = (box, fetch) => createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir, fetch });

const subscribe = async (box, provider, options = {}) => {
  const host = hostOn(box, provider.fetch);
  const hub = createEventHub({ host, settings: fakeSettings(), ...options });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, hub });
  await session.prompt('subscribe');
  const id = session.id;
  session.close();
  await hub.close();
  return { id };
};

const userTexts = (request) => request.body.messages.filter((message) => message.role === 'user').map((message) => String(message.content));

const SUBSCRIBE_TERMINAL = { tools: [{ name: 'run_code', args: { body: "return await events_on({ source: 'terminal-exit', filter: { code: 1 }, action: { type: 'prompt', prompt: 'read the terminal output' } });" } }] };

const wakeHub = (box, provider, options = {}) => createEventHub({ host: hostOn(box, provider.fetch), settings: fakeSettings(), sessionOptions: { interactive: false }, ...options });

test('a host registers a source and fires it with no session open: the saved session is resumed, runs the prompt, and is closed', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([SUBSCRIBE_TERMINAL, { text: 'subscribed' }, { text: 'terminal read' }]);
  const { id } = await subscribe(box, provider, { eventSources: [TERMINAL] });
  assert.equal(provider.requests.length, 2);
  const hub = wakeHub(box, provider);
  t.after(() => hub.close());
  await assert.rejects(hub.emit('terminal-exit', { code: 1 }), /unknown event source "terminal-exit"; registered sources: timer, idle/);
  hub.addSource(TERMINAL);
  assert.equal(hub.sessionOpen(id), false);
  assert.deepEqual(await hub.emit('terminal-exit', { code: 2 }), []);
  const fired = await hub.emit('terminal-exit', { code: 1 });
  assert.equal(fired.length, 1);
  await hub.idle();
  assert.equal(provider.requests.length, 3);
  const turns = userTexts(provider.requests[2]);
  assert.match(turns[0], /^subscribe/);
  assert.match(turns.at(-1), new RegExp(`<scheduled-follow-up job="${fired[0]}" reason="event:terminal-exit">\\nread the terminal output\\n</scheduled-follow-up>`));
  assert.equal(hub.sessionOpen(id), false);
  const saved = JSON.parse(readFileSync(join(box.sessionDir, `${id}.json`), 'utf8'));
  assert.equal(saved.messages.at(-1).text, 'terminal read');
  const log = readFileSync(join(box.sessionDir, 'events.json.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(log.map((entry) => entry.kind), ['fired']);
  assert.equal(JSON.parse(readFileSync(join(box.sessionDir, 'events.json'), 'utf8')).subscriptions[0].session, id);
});

test('a source is fired while the session is open: the open session takes it, no second session is opened, and the hub keeps it open', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([SUBSCRIBE_TERMINAL, { text: 'subscribed' }, { text: 'terminal read' }]);
  const host = hostOn(box, provider.fetch);
  let opened = 0;
  const hub = createEventHub({ host, settings: fakeSettings(), eventSources: [TERMINAL], openSession: async () => {
    opened += 1;
    throw new Error('must not open');
  } });
  t.after(() => hub.close());
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, hub });
  t.after(() => session.close());
  assert.equal(await session.prompt('subscribe'), 'subscribed');
  assert.equal(hub.sessionOpen(session.id), true);
  assert.equal((await hub.emit('terminal-exit', { code: 1 })).length, 1);
  await hub.idle();
  assert.equal(opened, 0);
  assert.equal(provider.requests.length, 3);
  assert.equal(session.messageCount(), 6);
  assert.equal(hub.sessionOpen(session.id), true);
  session.close();
  assert.equal(hub.sessionOpen(session.id), false);
});

test('emit returns before the woken turn ends, and a second event during the turn steers it instead of opening another session', async (t) => {
  const box = sandbox(t);
  const first = scriptedProvider([SUBSCRIBE_TERMINAL, { text: 'subscribed' }]);
  const { id } = await subscribe(box, first, { eventSources: [TERMINAL] });
  const slow = scriptedProvider([{ text: 'terminal read' }, { text: 'and the second' }]);
  const gate = gated(slow);
  t.after(() => gate.release());
  let opened = 0;
  const host = hostOn(box, gate.fetch);
  const hub = createEventHub({ host, settings: fakeSettings(), eventSources: [TERMINAL], sessionOptions: { interactive: false }, openSession: async (request) => {
    opened += 1;
    return createGmSession({ host, settings: fakeSettings(), interactive: false, hub, resume: request.sessionId });
  } });
  t.after(() => hub.close());
  const started = Date.now();
  assert.equal((await hub.emit('terminal-exit', { code: 1 })).length, 1);
  assert.equal(slow.requests.length, 0);
  for (let spin = 0; spin < 100 && !hub.sessionOpen(id); spin++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(hub.sessionOpen(id), true);
  const filter = (await hub.bus.list())[0];
  assert.equal((await hub.emit('terminal-exit', { code: 1, more: true })).length, 1);
  gate.release();
  await hub.idle();
  assert.equal(opened, 1);
  assert.equal(hub.sessionOpen(id), false);
  assert.ok(filter.fired >= 1 && Date.now() - started < 10000);
  const saved = JSON.parse(readFileSync(join(box.sessionDir, `${id}.json`), 'utf8'));
  assert.equal(saved.messages.filter((message) => message.role === 'user' && /scheduled-follow-up/.test(String(message.content))).length, 2);
});

test('a due timer wakes a closed session: the 10 minute schedule, end to end on the Node host with a fake clock', async (t) => {
  const box = sandbox(t);
  const clock = { at: Date.parse('2026-12-13T10:00:00Z') };
  const now = () => clock.at;
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await schedule_add({ every: '10m', prompt: 'check the tab again' });" } }] },
    { text: 'scheduled' },
    { text: 'checked once' },
    { text: 'checked twice' },
  ]);
  const { id } = await subscribe(box, provider, { now });
  const stored = JSON.parse(readFileSync(join(box.sessionDir, 'events.json'), 'utf8')).subscriptions[0];
  assert.equal(stored.every, 600000);
  assert.equal(stored.nextAt, clock.at + 600000);
  assert.equal(stored.session, id);
  const hub = wakeHub(box, provider, { now });
  t.after(() => hub.close());
  clock.at += 9 * 60000;
  assert.deepEqual(await hub.tick(clock.at), []);
  await hub.idle();
  assert.equal(provider.requests.length, 2);
  clock.at += 60000;
  assert.deepEqual(await hub.tick(clock.at), [stored.id]);
  await hub.idle();
  assert.equal(provider.requests.length, 3);
  assert.match(userTexts(provider.requests[2]).at(-1), /<scheduled-follow-up job="[^"]+" reason="interval">\ncheck the tab again\n<\/scheduled-follow-up>/);
  assert.equal(userTexts(provider.requests[2])[0].slice(0, 9), 'subscribe');
  assert.equal(hub.sessionOpen(id), false);
  clock.at += 5 * 60000;
  assert.deepEqual(await hub.tick(clock.at), []);
  clock.at += 5 * 60000;
  assert.deepEqual(await hub.tick(clock.at), [stored.id]);
  await hub.idle();
  assert.equal(provider.requests.length, 4);
  assert.equal(userTexts(provider.requests[3]).filter((text) => /scheduled-follow-up/.test(text)).length, 2);
  const after = JSON.parse(readFileSync(join(box.sessionDir, 'events.json'), 'utf8')).subscriptions[0];
  assert.equal(after.fired, 2);
  assert.equal(after.nextAt, clock.at + 600000);
  assert.equal(JSON.parse(readFileSync(join(box.sessionDir, `${id}.json`), 'utf8')).messages.at(-1).text, 'checked twice');
  assert.equal(readdirSync(box.sessionDir).filter((name) => name.endsWith('.json') && name !== 'events.json').length, 1);
});

test('a schedule that came due while nothing ran fires once on start, not once per missed interval', async (t) => {
  const box = sandbox(t);
  const clock = { at: Date.parse('2026-12-13T10:00:00Z') };
  const now = () => clock.at;
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await schedule_add({ every: '10m', prompt: 'check' });" } }] },
    { text: 'scheduled' },
    { text: 'caught up' },
  ]);
  await subscribe(box, provider, { now });
  clock.at += 3 * 3600000;
  const hub = wakeHub(box, provider, { now, intervalMs: 3600000 });
  t.after(() => hub.close());
  assert.equal((await hub.start()).length, 1);
  await hub.idle();
  assert.equal(provider.requests.length, 3);
  assert.equal((await hub.tick(clock.at)).length, 0);
});

test('a hub that starts ticking after another window ran reads the saved subscriptions first, and a timer that came due fires once', async (t) => {
  const box = sandbox(t);
  const clock = { at: Date.parse('2026-12-13T10:00:00Z') };
  const now = () => clock.at;
  const notes = [];
  const host = { ...hostOn(box, scriptedProvider([]).fetch), notify: (text) => notes.push(text) };
  const standby = createEventHub({ host, now, intervalMs: 3600000, limits: { perSubscription: 1000, global: 1000 } });
  t.after(() => standby.close());
  assert.deepEqual(await standby.bus.list(), []);
  const active = createEventHub({ host, now, intervalMs: 3600000 });
  await active.bus.on({ id: 'loop', source: 'timer', every: '1s', action: { type: 'notify', message: 'loop fired' } });
  clock.at += 120000;
  assert.deepEqual(await standby.start(), ['loop']);
  assert.deepEqual(notes, ['loop fired']);
  const [sub] = await standby.bus.list();
  assert.equal(sub.fired, 1);
  assert.equal(sub.nextAt, clock.at + 1000);
});

test('a notify subscription needs no session: the host callback runs and nothing is opened', async (t) => {
  const box = sandbox(t);
  const notes = [];
  const host = { ...hostOn(box, scriptedProvider([]).fetch), notify: (text) => notes.push(text) };
  let opened = 0;
  const hub = createEventHub({ host, eventSources: [TERMINAL], openSession: async () => {
    opened += 1;
  } });
  t.after(() => hub.close());
  await hub.bus.on({ source: 'terminal-exit', action: { type: 'notify', message: 'a terminal exited' } });
  assert.equal((await hub.emit('terminal-exit', { code: 0 })).length, 1);
  assert.deepEqual(notes, ['a terminal exited']);
  assert.equal(opened, 0);
});

test('a wake that cannot open its session fails loud: onError, the host callback and the event log all carry it, and nothing starts fresh', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([{ text: 'must not run' }]);
  const errors = [];
  const hub = wakeHub(box, provider, { eventSources: [TERMINAL], onError: (error, request) => errors.push([error.message, request.sub.id]) });
  t.after(() => hub.close());
  const sub = await hub.bus.on({ source: 'terminal-exit', session: 'session_gone', action: { type: 'prompt', prompt: 'x' } });
  assert.equal((await hub.emit('terminal-exit', {})).length, 1);
  await hub.idle();
  assert.deepEqual(errors, [['saved session session_gone not found; refusing a fresh start', sub.id]]);
  assert.equal(provider.requests.length, 0);
  assert.equal(readdirSync(box.sessionDir).filter((name) => name.startsWith('session_')).length, 0);
  const log = readFileSync(join(box.sessionDir, 'events.json.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(log.map((entry) => entry.kind), ['fired', 'wake-failed']);
  assert.match(log[1].error, /refusing a fresh start/);
});

test('a host wake callback replaces the default: it gets the request and an open function, for a browser host that drives its own UI', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([{ text: 'from the page' }]);
  const requests = [];
  const hub = wakeHub(box, provider, { eventSources: [TERMINAL], wake: async (request) => {
    requests.push({ kind: request.kind, text: request.text, session: request.session, source: request.source, event: request.event, hasOpen: typeof request.open });
  } });
  t.after(() => hub.close());
  const sub = await hub.bus.on({ source: 'terminal-exit', action: { type: 'prompt', prompt: 'look' } });
  await hub.emit('terminal-exit', { code: 3 });
  await hub.idle();
  assert.deepEqual(requests, [{ kind: 'prompt', text: `<scheduled-follow-up job="${sub.id}" reason="event:terminal-exit">\nlook\n</scheduled-follow-up>`, session: null, source: 'terminal-exit', event: { code: 3 }, hasOpen: 'function' }]);
  assert.equal(provider.requests.length, 0);
});

test('a session without a hub still has emitEvent, which refuses an unknown source, and its prompt actions do not block the emit', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([{ text: 'reacted' }]);
  const gate = gated(provider);
  t.after(() => gate.release());
  const host = hostOn(box, gate.fetch);
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, eventSources: [TERMINAL] });
  t.after(() => session.close());
  await session.events.on({ source: 'terminal-exit', action: { type: 'prompt', prompt: 'react' } });
  await assert.rejects(session.emitEvent('nope', {}), /unknown event source "nope"/);
  assert.equal((await session.emitEvent('terminal-exit', { code: 1 })).length, 1);
  assert.equal(provider.requests.length, 0);
  gate.release();
  await session.eventsIdle();
  assert.equal(provider.requests.length, 1);
});

test('the node adapter has the hub on host.eventHub and the CLI-style session picks it up', async (t) => {
  const box = sandbox(t);
  const provider = scriptedProvider([{ text: 'hi' }]);
  const host = hostOn(box, provider.fetch);
  const hub = createEventHub({ host, eventSources: [TERMINAL] });
  host.eventHub = hub;
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  assert.equal(hub.sessionOpen(session.id), true);
  assert.ok(session.tools().some((tool) => tool.name === 'events_on'));
  assert.equal(existsSync(hub.path), false);
});

test('gm events watch --once wakes the saved session that owns a due subscription and exits', async (t) => {
  const box = sandbox(t);
  writeFileSync(join(box.dir, 'keys.env'), 'OPENROUTER_API_KEY="watch-secret"\n');
  const seed = scriptedProvider([{ text: 'seeded' }]);
  const host = createNodeHost({ root: box.dir, home: box.dir, fetch: seed.fetch });
  const hub = createEventHub({ host, settings: fakeSettings() });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false, hub });
  await session.prompt('start here');
  const sub = await hub.bus.on({ source: 'timer', at: '2026-01-01T00:00:00Z', session: session.id, action: { type: 'prompt', prompt: 'nightly check' } });
  const id = session.id;
  session.close();
  await hub.close();
  const server = await startProviderServer([{ text: 'woken by the watcher' }]);
  t.after(() => server.close());
  const { stdout } = await run(process.execPath, [BIN, '--env-file', join(box.dir, 'keys.env'), '--base-url', server.url, '-m', 'fake/model', '--cwd', box.dir, 'events', 'watch', '--once'], { cwd: box.dir, env: { PATH: process.env.PATH, HOME: box.dir, USERPROFILE: box.dir } });
  assert.match(stdout, /watching .*events\.json \(1 subscription\)\ngm events: 1 fired\n/);
  assert.equal(server.requests.length, 1);
  const sent = server.requests[0].body.messages.filter((message) => message.role === 'user').map((message) => String(message.content));
  assert.match(sent[0], /^start here/);
  assert.match(sent.at(-1), new RegExp(`<scheduled-follow-up job="${sub.id}" reason="interval">\\nnightly check\\n</scheduled-follow-up>`));
  const saved = JSON.parse(readFileSync(join(createNodeHost({ root: box.dir, home: box.dir }).sessionDir, `${id}.json`), 'utf8'));
  assert.equal(saved.messages.at(-1).text, 'woken by the watcher');
  assert.ok(!stdout.includes('watch-secret'));
});
