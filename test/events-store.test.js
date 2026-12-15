import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus } from '../src/index.js';

const PATH = '/s/events.json';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const sharedStore = () => {
  const files = new Map();
  const ops = [];
  const faults = { before: null, exists: null, read: null, write: null };
  let holder = Promise.resolve();
  const missing = (path) => Object.assign(new Error(`ENOENT: no such file or directory: ${path}`), { code: 'ENOENT' });
  const hostFor = (name, { lock = true } = {}) => {
    const host = {
      notices: [],
      notify: (message) => host.notices.push(message),
      fsOp: async (payload) => {
        const { op, path } = payload;
        ops.push({ host: name, op, path, to: payload.to });
        if (faults.before) await faults.before(name, payload);
        if (op === 'exists') return { exists: faults.exists?.(name, payload) ?? files.has(path) };
        if (op === 'read') {
          if (!files.has(path)) throw missing(path);
          const fault = faults.read?.(name, payload);
          if (fault instanceof Error) throw fault;
          return { text: fault ?? files.get(path) };
        }
        if (op === 'stat') return { exists: files.has(path), size: files.has(path) ? files.get(path).length : 0 };
        if (op === 'write') {
          const content = payload.append ? (files.get(path) ?? '') + payload.content : payload.content;
          const fault = faults.write?.(name, payload);
          if (fault) {
            files.set(path, content.slice(0, Math.floor(content.length / 2)));
            throw new Error('window unloaded in the middle of the write');
          }
          files.set(path, content);
          return { path };
        }
        if (op === 'rename') {
          if (!files.has(payload.from)) throw missing(payload.from);
          files.set(payload.to, files.get(payload.from));
          files.delete(payload.from);
          return { path: payload.to };
        }
        if (op === 'remove') {
          if (!files.has(path) && payload.force !== true) throw missing(path);
          files.delete(path);
          return { path };
        }
        throw new Error(`unknown op ${op}`);
      },
    };
    if (lock) {
      host.withLock = (key, work) => {
        const run = holder.then(work);
        holder = run.catch(() => {});
        return run;
      };
    }
    return host;
  };
  const stored = () => JSON.parse(files.get(PATH));
  const ids = () => stored().subscriptions.map((sub) => sub.id).sort();
  const logLines = () => (files.get(`${PATH}.log`) ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { files, ops, faults, hostFor, stored, ids, logLines };
};

const actionsOf = (calls = []) => ({
  notify: async ({ sub }) => calls.push(sub.id),
  prompt: async ({ sub }) => calls.push(sub.id),
});

const busOn = (host, clock, calls) => createEventBus({ host, path: PATH, actions: actionsOf(calls), now: () => clock.now, random: () => 0.5 });
const notifyAction = { type: 'notify', message: 'tick' };

test('a stale instance that loaded before another added an entry does not drop that entry when it saves', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  const b = busOn(store.hostFor('b'), clock);
  await a.list();
  await b.list();
  await a.on({ id: 'from-a', source: 'timer', every: '10m', action: notifyAction });
  await b.on({ id: 'from-b', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['from-a', 'from-b']);
  assert.deepEqual((await a.list()).map((sub) => sub.id).sort(), ['from-a', 'from-b']);
});

test('a stale instance saving later cannot rewind the fire count or the next time another instance advanced', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  const b = busOn(store.hostFor('b'), clock);
  await a.on({ id: 'beat', source: 'timer', every: '1m', action: notifyAction });
  await b.list();
  for (const at of [61000, 121000, 181000]) await a.tick(at);
  const advanced = store.stored().subscriptions[0];
  assert.equal(advanced.fired, 3);
  await b.on({ id: 'other', source: 'timer', every: '1h', action: notifyAction });
  const after = store.stored().subscriptions.find((sub) => sub.id === 'beat');
  assert.equal(after.fired, 3);
  assert.equal(after.nextAt, advanced.nextAt);
});

test('an entry removed with events_off in one instance is not resurrected by another instance saving from its older memory', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  const b = busOn(store.hostFor('b'), clock);
  await a.on({ id: 'gone', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'stays', source: 'timer', every: '10m', action: notifyAction });
  await b.list();
  assert.equal(await a.off('gone'), true);
  await b.on({ id: 'new', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['new', 'stays']);
  assert.deepEqual((await b.list()).map((sub) => sub.id).sort(), ['new', 'stays']);
});

test('two saves started together in one instance land in order, so a slower first write cannot overwrite the second', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const bus = busOn(store.hostFor('a'), clock);
  await bus.list();
  let writes = 0;
  store.faults.before = async (_name, { op, path }) => {
    if (op === 'write' && path.startsWith(PATH) && !path.endsWith('.log')) {
      writes += 1;
      await sleep(writes === 1 ? 40 : 1);
    }
    if (op === 'rename') await sleep(writes === 1 ? 40 : 1);
  };
  await Promise.all([
    bus.on({ id: 'first', source: 'timer', every: '10m', action: notifyAction }),
    bus.on({ id: 'second', source: 'timer', every: '10m', action: notifyAction }),
  ]);
  assert.deepEqual(store.ids(), ['first', 'second']);
});

test('a load that finds the file missing for a moment loses nothing: the save re-reads the file it replaces', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'precious', source: 'timer', every: '10m', action: notifyAction });
  let hidden = 1;
  store.faults.exists = (name, { path }) => (name === 'b' && path === PATH && hidden-- > 0 ? false : undefined);
  const b = busOn(store.hostFor('b'), clock);
  await b.load();
  assert.equal(hidden, 0);
  await b.on({ id: 'second', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['precious', 'second']);
});

test('a read that fails blocks every save, writes nothing, and the instance works again once the filesystem does', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'precious', source: 'timer', every: '10m', action: notifyAction });
  const before = store.files.get(PATH);
  let broken = true;
  store.faults.read = (name, { path }) => (name === 'b' && path === PATH && broken ? new Error('EIO: i/o error') : undefined);
  const b = busOn(store.hostFor('b'), clock);
  await assert.rejects(b.on({ id: 'second', source: 'timer', every: '10m', action: notifyAction }), /EIO/);
  await assert.rejects(b.list(), /EIO/);
  assert.equal(store.files.get(PATH), before);
  assert.equal([...store.files.keys()].some((name) => name.includes('.corrupt-')), false);
  broken = false;
  await b.on({ id: 'second', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['precious', 'second']);
});

test('a file that does not parse is kept as events.json.corrupt-<ts>, the previous version is restored from events.json.bak, and the error is surfaced', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction });
  const whole = store.files.get(PATH);
  store.files.set(PATH, whole.slice(0, whole.length - 30));
  const host = store.hostFor('b');
  const b = busOn(host, { now: 5000 });
  assert.deepEqual((await b.list()).map((sub) => sub.id).sort(), ['one']);
  const copies = [...store.files.keys()].filter((name) => name.startsWith(`${PATH}.corrupt-`));
  assert.equal(copies.length, 1);
  assert.equal(store.files.get(copies[0]), whole.slice(0, whole.length - 30));
  assert.match(host.notices.join('\n'), /events\.json could not be read/);
  assert.ok(store.logLines().some((line) => line.kind === 'corrupt'));
  assert.deepEqual(store.ids(), ['one']);
});

test('a zero-byte events.json (a write cut off by an unload) is not read as an empty list and saved over the backup', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction });
  store.files.set(PATH, '');
  const b = busOn(store.hostFor('b'), clock);
  await b.on({ id: 'three', source: 'timer', every: '10m', action: notifyAction });
  assert.ok(store.ids().includes('one'));
  assert.ok(store.ids().includes('three'));
  assert.ok([...store.files.keys()].some((name) => name.startsWith(`${PATH}.corrupt-`)));
});

test('a write cut off by an unload leaves events.json as it was: the new version goes to a temp file and is renamed over it', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  const before = store.files.get(PATH);
  store.faults.write = (_name, { path, append }) => !append && path.startsWith(PATH) && !path.endsWith('.bak');
  await assert.rejects(a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction }), /unloaded/);
  assert.equal(store.files.get(PATH), before);
  store.faults.write = null;
  const b = busOn(store.hostFor('b'), clock);
  assert.deepEqual((await b.list()).map((sub) => sub.id), ['one']);
  assert.equal([...store.files.keys()].some((name) => name.includes('.corrupt-')), false);
});

test('a save that failed is not kept in memory: the next successful save does not write the entry the caller was told failed', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  store.faults.write = (_name, { path, append }) => !append && path.includes('.tmp') && path.startsWith(PATH);
  await assert.rejects(a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction }), /unloaded/);
  store.faults.write = null;
  assert.deepEqual((await a.list()).map((sub) => sub.id), ['one']);
  await a.on({ id: 'three', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['one', 'three']);
});

test('every save goes to a temp file and is renamed over events.json; events.json itself is never written in place', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction });
  await a.off('one');
  assert.equal(store.ops.filter((op) => op.op === 'write' && op.path === PATH).length, 0);
  assert.ok(store.ops.some((op) => op.op === 'rename' && op.to === PATH));
  assert.equal([...store.files.keys()].some((name) => name.includes('.tmp')), false);
});

test('the final save of an unloading window racing the start of the new window loses nothing', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const old = busOn(store.hostFor('old'), clock);
  await old.on({ id: 'timer-272', source: 'timer', every: '10m', action: notifyAction });
  const fresh = busOn(store.hostFor('new'), clock);
  store.faults.before = async (name, { op, path }) => {
    if (name === 'old' && ((op === 'write' && path === PATH) || op === 'rename')) await sleep(30);
  };
  await Promise.all([
    old.tick(1000 + 600000),
    sleep(5).then(() => fresh.reload()).then(() => fresh.on({ id: 'probe', source: 'timer', every: '1m', action: notifyAction })),
  ]);
  assert.deepEqual(store.ids(), ['probe', 'timer-272']);
  const timer = store.stored().subscriptions.find((sub) => sub.id === 'timer-272');
  assert.equal(timer.fired, 1);
});

test('a one-shot at timer firing removes only itself, even when a recurring timer has a similar id', async () => {
  const store = sharedStore();
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') };
  const calls = [];
  const bus = busOn(store.hostFor('a'), clock, calls);
  await bus.on({ id: 'ev-1', source: 'timer', every: '1m', action: notifyAction });
  await bus.on({ id: 'ev-1-once', source: 'timer', at: '2026-01-01T00:00:30Z', action: notifyAction });
  await bus.on({ id: 'ev', source: 'timer', daily: '23:59', action: notifyAction });
  await bus.tick(clock.now + 90000);
  assert.deepEqual(calls.sort(), ['ev-1', 'ev-1-once']);
  assert.deepEqual(store.ids(), ['ev', 'ev-1']);
});

test('nothing prunes an entry because of the clock: a timer left far in the past is kept, fires once at the next tick and stays', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const calls = [];
  const bus = busOn(store.hostFor('a'), clock, calls);
  await bus.on({ id: 'old-recurring', source: 'timer', every: '1m', action: notifyAction });
  await bus.on({ id: 'old-daily', source: 'timer', daily: '08:00', action: notifyAction });
  const later = busOn(store.hostFor('b'), { now: 1000 + 400 * 86400000 }, calls);
  await later.reload();
  assert.deepEqual((await later.tick(1000 + 400 * 86400000)).sort(), ['old-daily', 'old-recurring']);
  assert.deepEqual(await later.tick(1000 + 400 * 86400000 + 1000), []);
  assert.deepEqual(store.ids(), ['old-daily', 'old-recurring']);
});

test('a second subscription with an existing id is refused and does not replace or remove the first', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  const b = busOn(store.hostFor('b'), clock);
  await a.on({ id: 'same', source: 'timer', every: '10m', action: notifyAction });
  await assert.rejects(b.on({ id: 'same', source: 'timer', every: '1h', action: notifyAction }), /already exists/);
  await assert.rejects(a.on({ id: 'same', source: 'timer', every: '1h', action: notifyAction }), /already exists/);
  assert.equal(store.stored().subscriptions.length, 1);
  assert.equal(store.stored().subscriptions[0].every, 600000);
});

test('events_off is logged with its reason, and so is the completion of a one-shot timer', async () => {
  const store = sharedStore();
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') };
  const bus = busOn(store.hostFor('a'), clock);
  await bus.on({ id: 'cancel-me', source: 'timer', every: '1m', action: notifyAction });
  await bus.on({ id: 'once', source: 'timer', at: '2026-01-01T00:00:30Z', action: notifyAction });
  await bus.off('cancel-me');
  await bus.tick(clock.now + 60000);
  const removed = store.logLines().filter((line) => line.kind === 'removed');
  assert.deepEqual(removed.map((line) => [line.sub, line.reason]), [['cancel-me', 'events_off'], ['once', 'one-shot fired']]);
});

test('an entry that vanished from the file without a logged removal is logged as lost-entry and restored from events.json.bak when a hub starts', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'timer-272', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'other', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'cancelled', source: 'timer', every: '10m', action: notifyAction });
  await a.off('cancelled');
  const current = store.stored();
  assert.ok(JSON.parse(store.files.get(`${PATH}.bak`)).subscriptions.some((sub) => sub.id === 'cancelled'));
  const stripped = { version: 1, subscriptions: current.subscriptions.filter((sub) => sub.id !== 'timer-272') };
  store.files.set(PATH, `${JSON.stringify(stripped, null, 2)}\n`);
  const bak = JSON.parse(store.files.get(`${PATH}.bak`));
  store.files.set(`${PATH}.bak`, JSON.stringify({ ...bak, subscriptions: [...bak.subscriptions, current.subscriptions.find((sub) => sub.id === 'other')] }));
  const b = busOn(store.hostFor('b'), clock);
  await b.reload();
  assert.deepEqual(store.ids(), ['other', 'timer-272']);
  const lost = store.logLines().filter((line) => line.kind === 'lost-entry');
  assert.deepEqual(lost.map((line) => line.sub), ['timer-272']);
});

test('a running instance whose entry vanished from the file without a removal restores it from memory at its next save and logs lost-entry', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'keep', source: 'timer', every: '10m', action: notifyAction });
  await a.on({ id: 'other', source: 'timer', every: '10m', action: notifyAction });
  const stripped = { version: 1, subscriptions: store.stored().subscriptions.filter((sub) => sub.id !== 'keep') };
  store.files.set(PATH, `${JSON.stringify(stripped, null, 2)}\n`);
  await a.on({ id: 'newer', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['keep', 'newer', 'other']);
  assert.deepEqual(store.logLines().filter((line) => line.kind === 'lost-entry').map((line) => line.sub), ['keep']);
});

test('events.json.bak holds the version before the latest save and is rotated on each save', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a'), clock);
  await a.on({ id: 'one', source: 'timer', every: '10m', action: notifyAction });
  assert.equal(store.files.has(`${PATH}.bak`), false);
  await a.on({ id: 'two', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(JSON.parse(store.files.get(`${PATH}.bak`)).subscriptions.map((sub) => sub.id), ['one']);
  await a.on({ id: 'three', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(JSON.parse(store.files.get(`${PATH}.bak`)).subscriptions.map((sub) => sub.id), ['one', 'two']);
});

test('an instance that is behind does not fire a timer another instance already fired', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const calls = [];
  const a = busOn(store.hostFor('a'), clock, calls);
  const b = busOn(store.hostFor('b'), clock, calls);
  await a.on({ id: 'beat', source: 'timer', every: '1m', action: notifyAction });
  await b.list();
  assert.deepEqual(await a.tick(61000), ['beat']);
  assert.deepEqual(await b.tick(61000), []);
  assert.deepEqual(calls, ['beat']);
  assert.equal(store.stored().subscriptions[0].fired, 1);
});

test('a host with no lock still saves through the in-process queue, merged and atomic', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const a = busOn(store.hostFor('a', { lock: false }), clock);
  const b = busOn(store.hostFor('b', { lock: false }), clock);
  await a.on({ id: 'a', source: 'timer', every: '10m', action: notifyAction });
  await b.on({ id: 'b', source: 'timer', every: '10m', action: notifyAction });
  assert.deepEqual(store.ids(), ['a', 'b']);
});

test('events_off by another instance reaches an instance that has the entry in memory and is not saved back by it', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const calls = [];
  const a = busOn(store.hostFor('a'), clock, calls);
  const b = busOn(store.hostFor('b'), clock, calls);
  await a.on({ id: 'beat', source: 'timer', every: '1m', action: notifyAction });
  await b.list();
  await a.off('beat');
  assert.deepEqual(await b.tick(61000), []);
  assert.deepEqual(calls, []);
  assert.deepEqual(store.stored().subscriptions, []);
});

test('the window that runs the clock picks up an entry another window saved, and fires it', async () => {
  const store = sharedStore();
  const clock = { now: 1000 };
  const calls = [];
  const ticking = busOn(store.hostFor('a'), clock, calls);
  const other = busOn(store.hostFor('b'), clock, calls);
  await ticking.list();
  assert.deepEqual(await ticking.tick(2000), []);
  await other.on({ id: 'from-other-window', source: 'timer', every: '1m', action: notifyAction });
  assert.deepEqual(await ticking.tick(60999), []);
  assert.deepEqual(await ticking.tick(61000), ['from-other-window']);
  assert.deepEqual(calls, ['from-other-window']);
  assert.equal(store.stored().subscriptions[0].fired, 1);
});
