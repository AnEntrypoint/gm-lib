import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventBus, createSourceRegistry, everyMs, sourceInstructions } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-events-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

const recorder = () => {
  const calls = { prompt: [], run_code: [], notify: [] };
  const actions = {
    prompt: async ({ sub, event, source }) => calls.prompt.push({ prompt: sub.action.prompt, source, event }),
    run_code: async ({ sub }) => calls.run_code.push(sub.action.body),
    notify: async ({ sub }) => calls.notify.push(sub.action.message),
  };
  return { calls, actions };
};

const busAt = (host, clock, actions, limits = {}) => createEventBus({ host, path: join(host.home, 'events.json'), actions, limits, now: () => clock.now, random: () => 0.5 });

test('a timer subscription fires exactly on its interval and again one interval later', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 1000000 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  const sub = await bus.on({ source: 'timer', every: '10m', action: { type: 'prompt', prompt: 'check the tab' } });
  assert.equal(sub.nextAt, 1600000);
  assert.deepEqual(await bus.tick(1599999), []);
  assert.deepEqual(await bus.tick(1600000), [sub.id]);
  assert.equal(calls.prompt[0].source, 'timer');
  assert.deepEqual(await bus.tick(2200000), [sub.id]);
  assert.equal(calls.prompt.length, 2);
});

test('events_list reports a pending timer as armed', async (t) => {
  const { root, home } = sandbox(t);
  const bus = busAt(createNodeHost({ root, home }), { now: 1000000 }, recorder().actions);
  await bus.on({ source: 'timer', every: '10m', action: { type: 'notify', message: 'tick' } });
  assert.deepEqual((await bus.list()).map((sub) => [sub.source, sub.armed, sub.nextAt]), [['timer', true, 1600000]]);
});

test('a timer subscription reports the same armed state when created and when listed', async (t) => {
  const { root, home } = sandbox(t);
  const bus = busAt(createNodeHost({ root, home }), { now: 1000000 }, recorder().actions);
  const created = await bus.on({ source: 'timer', every: '10m', action: { type: 'notify', message: 'tick' } });
  assert.equal(created.armed, true);
  assert.deepEqual((await bus.list()).map((sub) => sub.armed), [true]);
  assert.deepEqual((await bus.list()).map((sub) => sub.armed), [true]);
  const reloaded = busAt(createNodeHost({ root, home }), { now: 1000000 }, recorder().actions);
  assert.deepEqual((await reloaded.list()).map((sub) => sub.armed), [true]);
});

test('listing subscriptions does not change them and the returned objects are copies', async (t) => {
  const { root, home } = sandbox(t);
  const bus = busAt(createNodeHost({ root, home }), { now: 1000000 }, recorder().actions);
  await bus.on({ source: 'timer', every: '10m', action: { type: 'notify', message: 'tick' } });
  const first = await bus.list();
  first[0].armed = false;
  first[0].nextAt = null;
  assert.deepEqual(await bus.list(), [{ ...first[0], armed: true, nextAt: 1600000 }]);
});

test('everyMs accepts days and weeks alongside seconds, minutes and hours', () => {
  assert.equal(everyMs('30s'), 30000);
  assert.equal(everyMs('2h'), 7200000);
  assert.equal(everyMs('365d'), 365 * 86400000);
  assert.equal(everyMs('2w'), 14 * 86400000);
  assert.throws(() => everyMs('1y'), /such as 30s, 10m, 2h, 7d or 2w/);
});

test('an at timer fires once and is removed; an at in the past still fires on the next tick', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: Date.parse('2026-12-13T10:00:00Z') };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  const sub = await bus.on({ source: 'timer', at: '2026-12-13T10:05:00Z', action: { type: 'notify', message: 'five minutes' } });
  assert.deepEqual(await bus.tick(Date.parse('2026-12-13T10:04:59Z')), []);
  assert.deepEqual(await bus.tick(Date.parse('2026-12-13T10:05:01Z')), [sub.id]);
  assert.deepEqual(await bus.tick(Date.parse('2026-12-13T10:06:00Z')), []);
  assert.deepEqual(calls.notify, ['five minutes']);
  assert.deepEqual((await bus.list()).map((item) => item.id), []);
});

test('an event subscription matches its source and filter, and each action runs its own handler', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 0 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  const tool = await bus.on({ source: 'tool-failure', filter: { tool: 'Bash' }, action: { type: 'prompt', prompt: 'a shell command failed' } });
  await bus.on({ source: 'turn-end', action: { type: 'run_code', body: 'return 1;' } });
  await bus.on({ source: 'rate-limit', action: { type: 'notify', message: 'rate limited' } });
  assert.deepEqual(await bus.emit('tool-failure', { tool: 'read_file', message: 'x' }), []);
  assert.deepEqual(await bus.emit('tool-failure', { tool: 'Bash', message: 'exit 2' }), [tool.id]);
  clock.now = 5000;
  await bus.emit('turn-end', { turns: 1 });
  await bus.emit('rate-limit', { provider: 'p', error: 'HTTP 429' });
  assert.equal(calls.prompt[0].event.message, 'exit 2');
  assert.deepEqual(calls.run_code, ['return 1;']);
  assert.deepEqual(calls.notify, ['rate limited']);
});

test('a filter matches a substring for strings and equality for other values', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 0 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  await bus.on({ source: 'title', filter: { value: 'Marrow', count: 2 }, action: { type: 'notify', message: 'hit' } });
  await bus.emit('title', { value: 'Marrow chat', count: 1 });
  clock.now = 2000;
  await bus.emit('title', { value: 'Marrow chat', count: 2 });
  assert.deepEqual(calls.notify, ['hit']);
});

test('a source rate limit stops a subscription after its quota and the global quota stops everything', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 0 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions, { perSubscription: 2, global: 3, dedupeMs: 0 });
  await bus.on({ source: 'a', action: { type: 'notify', message: 'a' } });
  await bus.on({ source: 'b', action: { type: 'notify', message: 'b' } });
  for (let step = 0; step < 3; step++) {
    clock.now = step;
    await bus.emit('a', { step });
  }
  assert.deepEqual(calls.notify, ['a', 'a']);
  await bus.emit('b', { step: 9 });
  assert.deepEqual(calls.notify, ['a', 'a', 'b']);
  await bus.emit('b', { step: 10 });
  assert.deepEqual(calls.notify, ['a', 'a', 'b']);
  clock.now = 61000;
  await bus.emit('b', { step: 11 });
  assert.deepEqual(calls.notify, ['a', 'a', 'b', 'b']);
});

test('a repeated identical event inside the dedupe window fires once', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 0 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions, { dedupeMs: 1000 });
  await bus.on({ source: 'x', action: { type: 'notify', message: 'once' } });
  await bus.emit('x', { id: 1 });
  clock.now = 500;
  await bus.emit('x', { id: 1 });
  clock.now = 1500;
  await bus.emit('x', { id: 1 });
  assert.deepEqual(calls.notify, ['once', 'once']);
});

test('subscriptions persist in the host folder and a new bus on the same folder restores them', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 0 };
  const first = busAt(host, clock, recorder().actions);
  await first.on({ id: 'keep-me', source: 'timer', every: '1m', action: { type: 'notify', message: 'tick' } });
  await first.on({ id: 'drop-me', source: 'turn-end', action: { type: 'notify', message: 'end' } });
  const second = busAt(host, clock, recorder().actions);
  assert.deepEqual((await second.list()).map((sub) => sub.id).sort(), ['drop-me', 'keep-me']);
  assert.equal(await second.off('drop-me'), true);
  assert.equal(await second.off('drop-me'), false);
  assert.deepEqual((await busAt(host, clock, recorder().actions).list()).map((sub) => sub.id), ['keep-me']);
});

test('a recurring timer that came due across a reload fires once, continues from now on its cadence, and persists its count', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 1000000 };
  const first = recorder();
  const bus = busAt(host, clock, first.actions, { perSubscription: 1000, global: 1000 });
  await bus.on({ id: 'loop', source: 'timer', every: '1s', action: { type: 'prompt', prompt: 'wake' } });
  for (let step = 0; step < 4; step += 1) {
    clock.now += 1000;
    assert.deepEqual(await bus.tick(), ['loop']);
  }
  const saved = (await busAt(host, clock, recorder().actions).list())[0];
  assert.equal(saved.fired, 4);
  assert.equal(saved.nextAt, 1005000);
  clock.now += 90000;
  const second = recorder();
  const reloaded = busAt(host, clock, second.actions, { perSubscription: 1000, global: 1000 });
  assert.equal((await reloaded.list())[0].nextAt, 1005000);
  assert.deepEqual(await reloaded.tick(), ['loop']);
  assert.equal(second.calls.prompt.length, 1);
  const after = (await reloaded.list())[0];
  assert.equal(after.fired, 5);
  assert.equal(after.nextAt, clock.now + 1000);
  assert.deepEqual(await reloaded.tick(), []);
  clock.now += 1000;
  assert.deepEqual(await reloaded.tick(), ['loop']);
  assert.equal(second.calls.prompt.length, 2);
  assert.equal((await busAt(host, clock, recorder().actions).list())[0].fired, 6);
});

test('an action that throws still persists the advanced schedule and the fire count, lets the other due subscriptions run, and rethrows', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 1000000 };
  const calls = [];
  const actions = { prompt: async () => { throw new Error('delivery broke'); }, notify: async ({ sub }) => calls.push(sub.id), run_code: async () => {} };
  const bus = busAt(host, clock, actions);
  await bus.on({ id: 'bad', source: 'timer', every: '1s', action: { type: 'prompt', prompt: 'wake' } });
  await bus.on({ id: 'good', source: 'timer', every: '1s', action: { type: 'notify', message: 'ok' } });
  clock.now += 1000;
  await assert.rejects(bus.tick(), /delivery broke/);
  assert.deepEqual(calls, ['good']);
  const stored = Object.fromEntries((await busAt(host, clock, actions).list()).map((sub) => [sub.id, sub]));
  assert.equal(stored.bad.nextAt, clock.now + 1000);
  assert.equal(stored.bad.fired, 1);
  assert.equal(stored.good.nextAt, clock.now + 1000);
  clock.now += 1000;
  await assert.rejects(bus.tick(), /delivery broke/);
  assert.deepEqual(calls, ['good', 'good']);
  const log = (await host.fsOp({ op: 'read', path: join(home, 'events.json.log') })).text;
  assert.match(log, /"kind":"action-failed","sub":"bad"/);
});

test('a one-shot timer whose action throws stays armed and fires on a later tick', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 1000000 };
  let broken = true;
  const calls = [];
  const bus = busAt(createNodeHost({ root, home }), clock, { prompt: async () => { if (broken) throw new Error('not yet'); calls.push('sent'); }, notify: async () => {}, run_code: async () => {} });
  await bus.on({ id: 'once', source: 'timer', at: new Date(1001000).toISOString(), action: { type: 'prompt', prompt: 'wake' } });
  clock.now = 1001000;
  await assert.rejects(bus.tick(), /not yet/);
  assert.equal((await bus.list())[0].armed, true);
  broken = false;
  clock.now = 1002000;
  assert.deepEqual(await bus.tick(), ['once']);
  assert.deepEqual(calls, ['sent']);
  assert.deepEqual(await bus.list(), []);
});

test('a bus that waited behind another lists what is saved, and reload replaces its memory with it', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 1000000 };
  const standby = busAt(host, clock, recorder().actions);
  assert.deepEqual(await standby.list(), []);
  const active = busAt(host, clock, recorder().actions);
  await active.on({ id: 'added', source: 'timer', every: '1m', action: { type: 'notify', message: 'tick' } });
  assert.deepEqual((await standby.list()).map((sub) => sub.id), ['added']);
  await standby.reload();
  assert.deepEqual((await standby.list()).map((sub) => sub.id), ['added']);
});

test('invalid subscriptions are refused with the reason', async (t) => {
  const { root, home } = sandbox(t);
  const bus = busAt(createNodeHost({ root, home }), { now: 0 }, recorder().actions);
  await assert.rejects(bus.on({ source: 'timer', action: { type: 'notify', message: 'x' } }), /exactly one of every, at or daily/);
  await assert.rejects(bus.on({ source: 'turn-end', every: '1m', action: { type: 'notify', message: 'x' } }), /apply to the timer source/);
  await assert.rejects(bus.on({ source: 'turn-end', action: { type: 'shell', command: 'x' } }), /action.type must be one of/);
  await assert.rejects(bus.on({ source: 'turn-end', action: { type: 'prompt', prompt: ' ' } }), /non-empty prompt/);
  await assert.rejects(bus.on({ source: 'timer', at: 'soon', action: { type: 'notify', message: 'x' } }), /ISO time/);
  assert.equal(everyMs('2h'), 7200000);
});

test('the source registry lists the built-in sources, takes host sources, and generates the instructions from them', () => {
  const registry = createSourceRegistry([{ name: 'title', description: 'A tab title changed.', fields: { value: { type: 'string', description: 'the new title' } }, example: 'events_on({ source: "title", filter: { value: "Marrow" }, action: { type: "prompt", prompt: "read the tab" } })' }]);
  assert.deepEqual(registry.names(), ['timer', 'idle', 'turn-end', 'tool-failure', 'rate-limit', 'model-change', 'subagent-done', 'title']);
  const text = sourceInstructions(registry);
  for (const source of registry.list()) {
    assert.match(text, new RegExp(`- ${source.name}: `));
    assert.ok(text.includes(source.example));
  }
  assert.match(text, /events_on\(\{ source, filter\?, every\?, at\?, action \}\)/);
  assert.throws(() => createSourceRegistry([{ name: 'Bad Name', description: 'x', fields: {}, example: 'x' }]), /lowercase letters/);
  assert.throws(() => createSourceRegistry([{ name: 'ok', description: '', fields: {}, example: 'x' }]), /needs a description/);
});

test('a daily timer fires at its local time each day', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: new Date(2026, 11, 13, 9, 0, 0).getTime() };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  const sub = await bus.on({ source: 'timer', daily: '10:00', action: { type: 'notify', message: 'ten o clock' } });
  assert.equal(sub.nextAt, new Date(2026, 11, 13, 10, 0, 0).getTime());
  assert.deepEqual(await bus.tick(new Date(2026, 11, 13, 9, 59, 59).getTime()), []);
  assert.deepEqual(await bus.tick(new Date(2026, 11, 13, 10, 0, 0).getTime()), [sub.id]);
  assert.deepEqual(await bus.tick(new Date(2026, 11, 13, 10, 30, 0).getTime()), []);
  assert.deepEqual(await bus.tick(new Date(2026, 11, 14, 10, 0, 0).getTime()), [sub.id]);
  assert.deepEqual(calls.notify, ['ten o clock', 'ten o clock']);
  await assert.rejects(bus.on({ source: 'timer', daily: '25:00', action: { type: 'notify', message: 'x' } }), /HH:MM/);
});

test('an idle subscription fires once after its quiet time, and re-arms on the next activity', async (t) => {
  const { root, home } = sandbox(t);
  const clock = { now: 0 };
  const { calls, actions } = recorder();
  const bus = busAt(createNodeHost({ root, home }), clock, actions);
  await bus.on({ source: 'idle', after: '1m', action: { type: 'notify', message: 'quiet' } });
  clock.now = 59000;
  assert.deepEqual(await bus.tick(), []);
  clock.now = 60000;
  assert.equal((await bus.tick()).length, 1);
  clock.now = 120000;
  assert.deepEqual(await bus.tick(), []);
  bus.touch();
  clock.now = 150000;
  assert.deepEqual(await bus.tick(), []);
  clock.now = 180000;
  assert.equal((await bus.tick()).length, 1);
  assert.deepEqual(calls.notify, ['quiet', 'quiet']);
});
