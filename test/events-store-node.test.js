import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createEventBus, createEventHub, eventTools, createSourceRegistry } from '../src/index.js';
import { createNodeHost } from '../src/node/index.js';

const run = promisify(execFile);
const SRC = pathToFileURL(fileURLToPath(new URL('../src/', import.meta.url))).href;

const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-lib-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'ws'));
  mkdirSync(join(dir, 'sessions'));
  return { dir, root: join(dir, 'ws'), home: join(dir, 'home'), sessionDir: join(dir, 'sessions') };
};

const WRITER = `
import { createEventBus } from '${SRC}index.js';
import { createNodeHost } from '${SRC}node/index.js';
const [root, home, sessionDir, tag, count] = process.argv.slice(1);
const host = createNodeHost({ root, home, sessionDir });
const bus = createEventBus({ host, path: sessionDir + '/events.json', actions: {} });
await bus.list();
for (let step = 0; step < Number(count); step++) await bus.on({ id: tag + '-' + step, source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
`;

test('processes sharing one events.json under the node host lock add entries concurrently and every one survives', async (t) => {
  const box = sandbox(t);
  const tags = ['p', 'q', 'r', 's'];
  await Promise.all(tags.map((tag) => run(process.execPath, ['--input-type=module', '-e', WRITER, box.root, box.home, box.sessionDir, tag, '8'], { windowsHide: true })));
  const stored = JSON.parse(readFileSync(join(box.sessionDir, 'events.json'), 'utf8'));
  assert.equal(stored.subscriptions.length, 32);
  assert.deepEqual(readdirSync(box.sessionDir).filter((name) => name.includes('.tmp') || name.endsWith('.lock')), []);
});

test('a node host saves events.json through a temp file and keeps the previous version in events.json.bak', async (t) => {
  const box = sandbox(t);
  const host = createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir });
  const path = join(box.sessionDir, 'events.json');
  const bus = createEventBus({ host, path, actions: {} });
  await bus.on({ id: 'one', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  await bus.on({ id: 'two', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  assert.deepEqual(JSON.parse(readFileSync(`${path}.bak`, 'utf8')).subscriptions.map((sub) => sub.id), ['one']);
  assert.deepEqual(readdirSync(box.sessionDir).sort(), ['events.json', 'events.json.bak']);
});

test('a truncated events.json on a real disk is kept as a corrupt copy, the backup is restored, and nothing empty is saved', async (t) => {
  const box = sandbox(t);
  const host = createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir });
  const path = join(box.sessionDir, 'events.json');
  const first = createEventBus({ host, path, actions: {} });
  await first.on({ id: 'one', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  await first.on({ id: 'two', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  const whole = readFileSync(path, 'utf8');
  writeFileSync(path, whole.slice(0, 40));
  const second = createEventBus({ host, path, actions: {} });
  assert.deepEqual((await second.list()).map((sub) => sub.id), ['one']);
  const copies = readdirSync(box.sessionDir).filter((name) => name.startsWith('events.json.corrupt-'));
  assert.equal(copies.length, 1);
  assert.equal(readFileSync(join(box.sessionDir, copies[0]), 'utf8'), whole.slice(0, 40));
  assert.equal(second.status().corruptCopy, join(box.sessionDir, copies[0]));
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).subscriptions.map((sub) => sub.id), ['one']);
});

test('a hub that starts after another window ran restores an entry that window lost, and says so in the log', async (t) => {
  const box = sandbox(t);
  const host = createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir });
  const path = join(box.sessionDir, 'events.json');
  const writer = createEventBus({ host, path, actions: {} });
  await writer.on({ id: 'timer-272', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  await writer.on({ id: 'probe', source: 'timer', every: '1h', action: { type: 'notify', message: 'x' } });
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, `${JSON.stringify({ version: 1, subscriptions: stored.subscriptions.filter((sub) => sub.id !== 'timer-272') })}\n`);
  const hub = createEventHub({ host, path, wake: async () => {}, intervalMs: 60000 });
  t.after(() => hub.close());
  await hub.start();
  assert.deepEqual((await hub.bus.list()).map((sub) => sub.id).sort(), ['probe', 'timer-272']);
  const log = readFileSync(`${path}.log`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(log.filter((entry) => entry.kind === 'lost-entry').map((entry) => entry.sub), ['timer-272']);
  assert.equal(existsSync(`${path}.bak`), true);
});

test('events_list tells which window runs the clock: this-window once the hub started, another-window while queued, stopped otherwise', async (t) => {
  const box = sandbox(t);
  const host = createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir });
  const hub = createEventHub({ host, path: join(box.sessionDir, 'events.json'), wake: async () => {}, intervalMs: 60000 });
  t.after(() => hub.close());
  const [, , , list] = eventTools(hub.bus, createSourceRegistry([]), { ticker: hub.ticker });
  await hub.bus.on({ id: 'beat', source: 'timer', every: '10m', action: { type: 'notify', message: 'x' } });
  const hint = async () => (await list.execute({}, {})).map((row) => [row.id, row.armed, row.ticker]);
  assert.deepEqual(await hint(), [['beat', true, 'stopped']]);
  hub.queued();
  assert.deepEqual(await hint(), [['beat', true, 'another-window']]);
  await hub.start();
  assert.deepEqual(await hint(), [['beat', true, 'this-window']]);
  hub.stop();
  assert.deepEqual(await hint(), [['beat', true, 'stopped']]);
});

test('two hubs on one folder: the one that does not tick still lists the timers the ticking one advanced', async (t) => {
  const box = sandbox(t);
  const host = createNodeHost({ root: box.root, home: box.home, sessionDir: box.sessionDir });
  const path = join(box.sessionDir, 'events.json');
  const clock = { now: 1000000 };
  const fired = [];
  const make = () => createEventHub({ host, path, now: () => clock.now, wake: async () => {}, intervalMs: 3600000 });
  const active = make();
  const standby = make();
  t.after(() => Promise.all([active.close(), standby.close()]));
  await active.bus.on({ id: 'beat', source: 'timer', every: '1m', action: { type: 'notify', message: 'x' } });
  standby.queued();
  assert.equal((await standby.bus.list()).length, 1);
  await active.start();
  clock.now = 1060000;
  fired.push(...(await active.tick()));
  assert.deepEqual(fired, ['beat']);
  const row = (await standby.bus.list())[0];
  assert.equal(row.fired, 1);
  assert.equal(row.nextAt, 1120000);
  clock.now = 1120000;
  assert.deepEqual(await standby.tick(), ['beat']);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).subscriptions[0].fired, 2);
});
