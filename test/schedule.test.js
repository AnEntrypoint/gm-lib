import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmSession, createScheduler, everyMs } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';
import { fakeSettings, scriptedProvider, toolMessages } from '../src/testing/fake-provider.js';

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-schedule-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  return { root: join(dir, 'ws'), home: join(dir, 'home') };
};

const schedulerAt = (host, clock, fired) => createScheduler({
  host,
  path: join(host.home, 'schedules.json'),
  now: () => clock.now,
  deliver: async (prompt, meta) => {
    fired.push({ prompt, reason: meta.reason });
  },
});

test('every accepts durations and rejects shorter than a second or malformed values', () => {
  assert.equal(everyMs('10m'), 600000);
  assert.equal(everyMs('30s'), 30000);
  assert.equal(everyMs('2h'), 7200000);
  assert.throws(() => everyMs('500ms'), /duration such as/);
  assert.throws(() => everyMs('0s'), /at least 1000 ms/);
  assert.throws(() => everyMs('soon'), /duration such as/);
});

test('an interval job fires exactly when its interval has passed, and then again one interval later', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 1000000 };
  const fired = [];
  const scheduler = schedulerAt(host, clock, fired);
  const job = await scheduler.add({ every: '10m', prompt: 'check the tab' });
  assert.equal(job.nextAt, 1600000);
  assert.deepEqual(await scheduler.tick(1599999), []);
  assert.deepEqual(await scheduler.tick(1600000), [job.id]);
  assert.deepEqual(fired, [{ prompt: 'check the tab', reason: 'interval' }]);
  assert.deepEqual(await scheduler.tick(2199999), []);
  assert.deepEqual(await scheduler.tick(2200000), [job.id]);
  assert.equal(fired.length, 2);
});

test('an event job fires on a matching event only, and the match is a substring of the value', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 0 };
  const fired = [];
  const scheduler = schedulerAt(host, clock, fired);
  const job = await scheduler.add({ event: { type: 'title', match: 'Marrow' }, prompt: 'the Marrow tab changed' });
  assert.deepEqual(await scheduler.emit({ type: 'title', value: 'Other tab' }), []);
  assert.deepEqual(await scheduler.emit({ type: 'url', value: 'Marrow' }), []);
  assert.deepEqual(await scheduler.emit({ type: 'title', value: 'Tab: Marrow chat' }), [job.id]);
  assert.deepEqual(fired, [{ prompt: 'the Marrow tab changed', reason: 'event:title' }]);
});

test('jobs persist in the host folder and a new scheduler on the same folder restores and fires them', async (t) => {
  const { root, home } = sandbox(t);
  const host = createNodeHost({ root, home });
  const clock = { now: 500 };
  const first = schedulerAt(host, clock, []);
  const job = await first.add({ every: '1m', prompt: 'follow up', id: 'follow-1' });
  const fired = [];
  const reloaded = schedulerAt(host, clock, fired);
  assert.deepEqual((await reloaded.list()).map((item) => item.id), ['follow-1']);
  assert.deepEqual(await reloaded.tick(job.nextAt), ['follow-1']);
  assert.equal(fired.length, 1);
  assert.equal(await reloaded.remove('follow-1'), true);
  assert.deepEqual(await schedulerAt(host, clock, []).list(), []);
});

test('a job needs a prompt and exactly one trigger', async (t) => {
  const { root, home } = sandbox(t);
  const scheduler = schedulerAt(createNodeHost({ root, home }), { now: 0 }, []);
  await assert.rejects(scheduler.add({ every: '1m', prompt: '  ' }), /non-empty/);
  await assert.rejects(scheduler.add({ prompt: 'x' }), /exactly one/);
  await assert.rejects(scheduler.add({ every: '1m', event: { type: 'title' }, prompt: 'x' }), /exactly one/);
});

test('a model schedules a follow-up with schedule_add, and the follow-up runs as a new turn when it is due', async (t) => {
  const { root, home } = sandbox(t);
  const provider = scriptedProvider([
    { tools: [{ name: 'run_code', args: { body: "return await schedule_add({ every: '10m', prompt: 'check the tab again' });" } }] },
    { text: 'scheduled' },
    { text: 'followed up' },
  ]);
  const host = createNodeHost({ root, home, fetch: provider.fetch });
  const session = await createGmSession({ host, settings: fakeSettings(), interactive: false });
  t.after(() => session.close());
  assert.equal(await session.prompt('check the tab every ten minutes'), 'scheduled');
  assert.equal(JSON.parse(JSON.parse(toolMessages(provider.requests[1].body)[0].content)).every, 600000);
  const [job] = await session.schedule.list();
  assert.equal(job.prompt, 'check the tab again');
  assert.deepEqual(await session.schedule.tick(job.nextAt), [job.id]);
  await session.eventsIdle();
  const followUp = provider.requests[2].body.messages.filter((message) => message.role === 'user').at(-1).content;
  assert.ok(followUp.includes(`<scheduled-follow-up job="${job.id}" reason="interval">`));
  assert.match(followUp, /check the tab again/);
});
