import { defineTool } from './common.js';
import { matchesFilter } from './event-sources.js';

const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
const MIN_EVERY_MS = 1000;
const WINDOW_MS = 60000;
const ACTION_TYPES = ['prompt', 'run_code', 'notify'];
const SOURCE_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const DEFAULT_LIMITS = Object.freeze({ perSubscription: 10, global: 60, dedupeMs: 1000, logBytes: 1000000, syncMs: 5000 });

export const everyMs = (value) => {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < MIN_EVERY_MS) throw new TypeError(`every must be at least ${MIN_EVERY_MS} ms`);
    return value;
  }
  const match = /^(\d+)(s|m|h|d|w)$/.exec(String(value ?? '').trim());
  if (!match) throw new TypeError(`every must be a duration such as 30s, 10m, 2h, 7d or 2w; got "${value}"`);
  const ms = Number(match[1]) * UNIT_MS[match[2]];
  if (ms < MIN_EVERY_MS) throw new TypeError(`every must be at least ${MIN_EVERY_MS} ms`);
  return ms;
};

const nextDaily = (hhmm, from) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  const next = new Date(from);
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= from) next.setDate(next.getDate() + 1);
  return next.getTime();
};

const DAILY = /^([01]\d|2[0-3]):([0-5]\d)$/;

const STORE_VERSION = 1;
const MAX_REMOVED = 200;
const READ_ATTEMPTS = 3;
const READ_RETRY_MS = 25;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const isNumber = (value) => typeof value === 'number';
const latest = (a, b) => (isNumber(a) && isNumber(b) ? Math.max(a, b) : isNumber(a) ? a : isNumber(b) ? b : null);
const oneShot = (sub) => sub.source === 'timer' && sub.every === null && sub.daily === null;

const fromDisk = (sub) => (sub.source === 'idle' ? { ...sub, rev: sub.rev ?? 0 } : { ...sub, rev: sub.rev ?? 0, armed: sub.nextAt !== null });

const parseStore = (text) => {
  const data = JSON.parse(text);
  if (data === null || typeof data !== 'object' || !Array.isArray(data.subscriptions ?? [])) throw new TypeError('the file has no subscriptions list');
  const entries = new Map();
  for (const sub of data.subscriptions ?? []) {
    if (sub === null || typeof sub !== 'object' || typeof sub.id !== 'string' || typeof sub.action?.type !== 'string') throw new TypeError('the file holds a malformed subscription');
    entries.set(sub.id, fromDisk(sub));
  }
  const removed = (data.removed ?? []).filter((entry) => entry && typeof entry.id === 'string');
  return { entries, removed };
};

const mergeEntry = (local, disk) => {
  const winner = (disk.rev ?? 0) > (local.rev ?? 0) ? disk : local;
  const nextAt = winner.source === 'idle' ? null : latest(local.nextAt, disk.nextAt);
  return {
    ...winner,
    rev: Math.max(local.rev ?? 0, disk.rev ?? 0),
    updatedAt: latest(local.updatedAt, disk.updatedAt),
    fired: Math.max(local.fired ?? 0, disk.fired ?? 0),
    lastFiredAt: latest(local.lastFiredAt, disk.lastFiredAt),
    nextAt,
    armed: winner.source === 'idle' ? winner.armed : nextAt !== null,
  };
};

export const createEventBus = ({ host, path, actions = {}, limits = {}, now = () => Date.now(), random = Math.random }) => {
  const config = { ...DEFAULT_LIMITS, ...limits };
  const subs = new Map();
  const pending = new Set();
  const removals = new Map();
  let known = new Set();
  const globalFires = [];
  const subFires = new Map();
  const seen = new Map();
  const status = { corruptCopy: null };
  let loaded = null;
  let checkBackup = true;
  let queue = Promise.resolve();
  let serial = 0;
  let ticking = false;
  let lastSync = null;
  let lastActivity = now();
  const newId = () => {
    let id;
    do {
      serial += 1;
      id = `ev-${Date.now().toString(36)}-${serial.toString(36)}`;
    } while (subs.has(id));
    return id;
  };

  const withStoreLock = (work) => (typeof host.withLock === 'function' ? host.withLock(path, work) : work());
  const exclusive = (work) => {
    const run = queue.then(() => withStoreLock(work));
    queue = run.catch(() => {});
    return run;
  };

  const logRaw = async (entry) => {
    const target = `${path}.log`;
    const info = await host.fsOp({ op: 'stat', path: target, fresh: true });
    if (info.exists && info.size >= config.logBytes) {
      await host.fsOp({ op: 'remove', path: `${target}.1`, force: true });
      await host.fsOp({ op: 'rename', from: target, to: `${target}.1` });
    }
    await host.fsOp({ op: 'write', path: target, append: true, fresh: true, content: `${JSON.stringify({ at: now(), ...entry })}\n` });
  };
  const log = (entry) => withStoreLock(() => logRaw(entry));

  const textOf = async (file) => {
    if (!(await host.fsOp({ op: 'exists', path: file, fresh: true })).exists) return null;
    return (await host.fsOp({ op: 'read', path: file, fresh: true })).text;
  };

  const readStore = async () => {
    let failure = null;
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      if (attempt > 0) await wait(READ_RETRY_MS);
      const text = await textOf(path);
      if (text === null) return { text: null, entries: new Map(), removed: [] };
      try {
        return { text, ...parseStore(text) };
      } catch (error) {
        failure = { text, error };
      }
    }
    return { text: null, entries: new Map(), removed: [], corrupt: failure };
  };

  const readBackup = async () => {
    const text = await textOf(`${path}.bak`);
    if (text === null) return null;
    try {
      return parseStore(text);
    } catch {
      return null;
    }
  };

  const recover = async (disk) => {
    const copy = `${path}.corrupt-${now()}`;
    await host.fsOp({ op: 'write', path: copy, content: disk.corrupt.text });
    status.corruptCopy = copy;
    const reason = String(disk.corrupt.error?.message ?? disk.corrupt.error);
    const backup = await readBackup();
    await logRaw({ kind: 'corrupt', file: copy, error: reason, restoredFromBackup: backup !== null });
    host.notify?.(`events.json could not be read (${reason}); the raw file is kept as ${copy}${backup ? ' and the previous version was restored' : ''}`);
    return { text: null, entries: backup?.entries ?? new Map(), removed: backup?.removed ?? [], healed: true };
  };

  const logged = async (id) => {
    const found = { removed: false, fired: false };
    for (const file of [`${path}.log.1`, `${path}.log`]) {
      const text = await textOf(file);
      if (text === null) continue;
      for (const line of text.split('\n')) {
        if (!line.includes(id)) continue;
        let entry = null;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (entry.sub !== id) continue;
        if (entry.kind === 'removed') found.removed = true;
        if (entry.kind === 'fired') found.fired = true;
      }
    }
    return found;
  };

  const gone = async (sub) => {
    const outcome = await logged(sub.id);
    return outcome.removed || (oneShot(sub) && outcome.fired);
  };

  const mergeDisk = async (disk) => {
    const lost = [];
    const tombstones = new Map(disk.removed.map((entry) => [entry.id, entry]));
    for (const [id, entry] of disk.entries) {
      if (removals.has(id)) continue;
      const mine = subs.get(id);
      if (mine) Object.assign(mine, mergeEntry(mine, entry));
      else subs.set(id, entry);
    }
    for (const [id, mine] of [...subs]) {
      if (disk.entries.has(id)) continue;
      const tomb = tombstones.get(id);
      if (tomb && tomb.at >= mine.createdAt) {
        subs.delete(id);
        pending.delete(id);
      } else if (known.has(id)) {
        if (await gone(mine)) {
          subs.delete(id);
          pending.delete(id);
        } else {
          lost.push({ kind: 'lost-entry', sub: id, restoredFrom: 'memory' });
          pending.add(id);
        }
      }
    }
    return lost;
  };

  const restoreFromBackup = async (disk) => {
    const backup = await readBackup();
    const lost = [];
    if (backup === null) return lost;
    const tombstones = new Set([...disk.removed, ...backup.removed].map((entry) => entry.id));
    for (const [id, entry] of backup.entries) {
      if (subs.has(id) || removals.has(id) || tombstones.has(id)) continue;
      if (await gone(entry)) continue;
      subs.set(id, entry);
      pending.add(id);
      lost.push({ kind: 'lost-entry', sub: id, restoredFrom: 'events.json.bak' });
    }
    return lost;
  };

  const writeStore = async (disk) => {
    const removed = new Map();
    for (const entry of [...disk.removed, ...removals.values()]) removed.set(entry.id, entry);
    for (const id of subs.keys()) removed.delete(id);
    const document = { version: STORE_VERSION, subscriptions: [...subs.values()], removed: [...removed.values()].slice(-MAX_REMOVED) };
    const text = `${JSON.stringify(document, null, 2)}\n`;
    if (text === disk.text) return;
    if (disk.text !== null) await host.fsOp({ op: 'write', path: `${path}.bak`, content: disk.text });
    const temp = `${path}.tmp-${Math.floor(random() * 1e9).toString(36)}`;
    try {
      await host.fsOp({ op: 'write', path: temp, content: text });
      await host.fsOp({ op: 'rename', from: temp, to: path });
    } catch (error) {
      await host.fsOp({ op: 'remove', path: temp, force: true }).catch(() => {});
      throw error;
    }
  };

  const transact = (mutate = () => {}) => exclusive(async () => {
    const stored = await readStore();
    const disk = stored.corrupt ? await recover(stored) : stored;
    const lost = await mergeDisk(disk);
    if (checkBackup) lost.push(...(await restoreFromBackup(disk)));
    for (const entry of lost) await logRaw(entry);
    const result = await mutate();
    if (pending.size > 0 || removals.size > 0 || disk.healed) await writeStore(disk);
    checkBackup = false;
    removals.clear();
    pending.clear();
    known = new Set(subs.keys());
    return result;
  });

  const load = () => {
    loaded ??= transact().catch((error) => {
      loaded = null;
      throw error;
    });
    return loaded;
  };

  const mark = (sub) => {
    sub.rev = (sub.rev ?? 0) + 1;
    sub.updatedAt = now();
    pending.add(sub.id);
  };

  const remove = (sub, reason) => {
    subs.delete(sub.id);
    pending.delete(sub.id);
    removals.set(sub.id, { id: sub.id, at: now(), reason });
  };

  const persist = () => transact();

  const admitted = (sub, t) => {
    while (globalFires.length > 0 && t - globalFires[0] >= WINDOW_MS) globalFires.shift();
    const mine = (subFires.get(sub.id) ?? []).filter((at) => t - at < WINDOW_MS);
    subFires.set(sub.id, mine);
    return globalFires.length < config.global && mine.length < config.perSubscription;
  };

  const fire = async (sub, event, source) => {
    const t = now();
    const key = `${sub.id}|${JSON.stringify(event)}`;
    for (const [signature, at] of seen) if (t - at >= config.dedupeMs) seen.delete(signature);
    if (seen.has(key)) {
      await log({ kind: 'deduped', sub: sub.id, source });
      return 'deduped';
    }
    if (!admitted(sub, t)) {
      await log({ kind: 'rate-limited', sub: sub.id, source });
      return 'rate-limited';
    }
    seen.set(key, t);
    globalFires.push(t);
    subFires.get(sub.id).push(t);
    sub.fired += 1;
    sub.lastFiredAt = t;
    const handler = actions[sub.action.type];
    if (typeof handler !== 'function') throw new Error(`no handler for action ${sub.action.type}`);
    await handler({ sub, event, source });
    await log({ kind: 'fired', sub: sub.id, source, action: sub.action.type });
    return 'fired';
  };

  return {
    path,
    load,
    status: () => ({ ...status }),
    reload() {
      loaded = null;
      checkBackup = true;
      subs.clear();
      pending.clear();
      removals.clear();
      known = new Set();
      return load();
    },
    async on({ id, source, filter = null, every, at, daily, after, action, session = null }) {
      await load();
      if (typeof source !== 'string' || source === '') throw new TypeError('source must be a registered source name');
      if (!action || !ACTION_TYPES.includes(action.type)) throw new TypeError(`action.type must be one of ${ACTION_TYPES.join(', ')}`);
      if (action.type === 'prompt' && (typeof action.prompt !== 'string' || action.prompt.trim() === '')) throw new TypeError('a prompt action needs a non-empty prompt');
      if (action.type === 'run_code' && (typeof action.body !== 'string' || action.body.trim() === '')) throw new TypeError('a run_code action needs a body');
      if (action.type === 'notify' && (typeof action.message !== 'string' || action.message === '')) throw new TypeError('a notify action needs a message');
      if (source === 'timer' && [every, at, daily].filter((value) => value !== undefined).length !== 1) throw new TypeError('a timer source needs exactly one of every, at or daily');
      if (source === 'idle' && after === undefined) throw new TypeError('an idle source needs after, a duration such as 5m');
      if (source !== 'timer' && source !== 'idle' && (every !== undefined || at !== undefined || daily !== undefined)) throw new TypeError(`every, at and daily apply to the timer source, not ${source}`);
      if (daily !== undefined && !DAILY.test(String(daily))) throw new TypeError(`daily must be a local time HH:MM; got "${daily}"`);
      const everyInMs = every === undefined ? null : everyMs(every);
      const idleMs = after === undefined ? null : everyMs(after);
      const atMs = at === undefined ? null : Date.parse(at);
      if (atMs !== null && Number.isNaN(atMs)) throw new TypeError(`at must be an ISO time; got "${at}"`);
      const dailyAt = daily === undefined ? null : String(daily);
      let sub = null;
      try {
        await transact(() => {
          const subId = id ?? newId();
          if (subs.has(subId)) throw new TypeError(`a subscription named ${subId} already exists`);
          const firstAt = everyInMs !== null ? now() + everyInMs : dailyAt !== null ? nextDaily(dailyAt, now()) : atMs;
          sub = { id: subId, source, session, filter, every: everyInMs, daily: dailyAt, after: idleMs, at: atMs, nextAt: source === 'idle' ? null : firstAt, armed: true, action, createdAt: now(), updatedAt: now(), rev: 1, fired: 0, lastFiredAt: null };
          subs.set(subId, sub);
          pending.add(subId);
        });
      } catch (error) {
        if (sub !== null) {
          subs.delete(sub.id);
          pending.delete(sub.id);
        }
        throw error;
      }
      return { ...sub };
    },
    note: (entry) => log(entry),
    touch() {
      lastActivity = now();
      for (const sub of subs.values()) {
        if (sub.source === 'idle' && !sub.armed) {
          sub.armed = true;
          mark(sub);
        }
      }
    },
    async off(id, reason = 'events_off') {
      await load();
      let sub = null;
      try {
        await transact(() => {
          sub = subs.get(id) ?? null;
          if (sub !== null) remove(sub, reason);
        });
      } catch (error) {
        if (sub !== null) {
          subs.set(id, sub);
          removals.delete(id);
        }
        throw error;
      }
      if (sub === null) return false;
      await log({ kind: 'removed', sub: id, reason }).catch(() => {});
      return true;
    },
    async list() {
      await load();
      await transact();
      return [...subs.values()].map((sub) => ({ ...sub }));
    },
    async tick(time = now()) {
      if (ticking) return [];
      ticking = true;
      try {
        await load();
        const refresh = async () => {
          lastSync = time;
          await transact();
        };
        if (lastSync === null || time - lastSync >= config.syncMs) await refresh();
        const dueNow = () => [...subs.values()].filter((sub) => (sub.source === 'timer' && sub.nextAt !== null && sub.nextAt <= time) || (sub.source === 'idle' && sub.armed && time - lastActivity >= sub.after));
        if (dueNow().length === 0) return [];
        if (lastSync !== time) await refresh();
        const due = dueNow();
        const fired = [];
        const failures = [];
        const completed = [];
        for (const sub of due) {
          const previous = sub.nextAt;
          mark(sub);
          try {
            if (sub.source === 'idle') {
              sub.armed = false;
              if ((await fire(sub, { source: 'idle', idleMs: time - lastActivity }, 'idle')) === 'fired') fired.push(sub.id);
              continue;
            }
            sub.nextAt = sub.every !== null ? time + sub.every : sub.daily !== null ? nextDaily(sub.daily, time) : null;
            sub.armed = sub.nextAt !== null;
            const outcome = await fire(sub, { source: 'timer', at: time }, 'timer');
            if (outcome === 'fired') fired.push(sub.id);
            if (oneShot(sub) && outcome === 'fired') {
              remove(sub, 'one-shot fired');
              completed.push(sub);
            }
            if (oneShot(sub) && outcome !== 'fired') {
              sub.nextAt = previous;
              sub.armed = true;
            }
          } catch (error) {
            failures.push(error);
            if (oneShot(sub)) {
              sub.nextAt = previous;
              sub.armed = true;
            }
            await log({ kind: 'action-failed', sub: sub.id, source: sub.source, error: String(error?.message ?? error) }).catch(() => {});
          }
        }
        await persist();
        for (const sub of completed) await log({ kind: 'removed', sub: sub.id, reason: 'one-shot fired' }).catch(() => {});
        if (failures.length > 0) throw failures[0];
        return fired;
      } finally {
        ticking = false;
      }
    },
    async emit(source, event = {}) {
      await load();
      const hit = [...subs.values()].filter((sub) => sub.source === source && sub.source !== 'timer' && matchesFilter(sub.filter, event));
      const fired = [];
      for (const sub of hit) {
        if ((await fire(sub, event, source)) === 'fired') {
          fired.push(sub.id);
          mark(sub);
        }
      }
      if (hit.length > 0) await persist();
      return fired;
    },
  };
};

const field = (type, description) => ({ type, description });

export const BUILT_IN_SOURCES = Object.freeze([
  { name: 'timer', description: 'Time: repeats on an interval, or fires once at a time.', fields: { every: field('duration', 'repeat interval such as 30s, 10m, 2h or 7d'), at: field('iso-time', 'fire once at this ISO time'), daily: field('HH:MM', 'every day at this local time') }, example: 'events_on({ source: "timer", every: "10m", action: { type: "prompt", prompt: "check the tab again" } })' },
  { name: 'idle', description: 'The agent has had no activity for the given time.', fields: { after: field('duration', 'how long without activity, such as 5m') }, example: 'events_on({ source: "idle", after: "5m", action: { type: "notify", message: "agent has been idle for five minutes" } })' },
  { name: 'turn-end', description: 'The agent finished a turn.', fields: { turns: field('number', 'turns completed so far') }, example: 'events_on({ source: "turn-end", action: { type: "notify", message: "turn finished" } })' },
  { name: 'tool-failure', description: 'A tool call returned an error.', fields: { tool: field('string', 'tool name'), message: field('string', 'error text') }, example: 'events_on({ source: "tool-failure", filter: { tool: "Bash" }, action: { type: "prompt", prompt: "a shell command failed; look at it" } })' },
  { name: 'rate-limit', description: 'A model request was rate limited or refused for its key.', fields: { provider: field('string', 'provider name'), error: field('string', 'error text') }, example: 'events_on({ source: "rate-limit", action: { type: "notify", message: "rate limited" } })' },
  { name: 'model-change', description: 'The model changed, for example after a fallback.', fields: { from: field('string', 'model before'), to: field('string', 'model after') }, example: 'events_on({ source: "model-change", action: { type: "notify", message: "model changed" } })' },
  { name: 'subagent-done', description: 'A subagent finished and reported.', fields: { agent: field('string', 'subagent name') }, example: 'events_on({ source: "subagent-done", action: { type: "prompt", prompt: "read the subagent report" } })' },
]);

export const createSourceRegistry = (extra = []) => {
  const sources = new Map();
  const register = (definition) => {
    if (!definition || typeof definition !== 'object') throw new TypeError('a source is an object with name, description, fields and example');
    if (!SOURCE_NAME.test(definition.name ?? '')) throw new TypeError(`source name must be lowercase letters, digits and dashes: "${definition.name}"`);
    if (typeof definition.description !== 'string' || definition.description === '') throw new TypeError(`source ${definition.name} needs a description`);
    if (typeof definition.fields !== 'object' || definition.fields === null) throw new TypeError(`source ${definition.name} needs a fields object`);
    if (typeof definition.example !== 'string' || definition.example === '') throw new TypeError(`source ${definition.name} needs an example call`);
    sources.set(definition.name, Object.freeze({ ...definition, fields: Object.freeze({ ...definition.fields }) }));
    return definition.name;
  };
  for (const definition of [...BUILT_IN_SOURCES, ...extra]) register(definition);
  return {
    register,
    unregister: (name) => sources.delete(name),
    has: (name) => sources.has(name),
    list: () => [...sources.values()],
    names: () => [...sources.keys()],
  };
};

export const sourceInstructions = (registry) => [
  '# Event sources',
  '',
  'Subscribe with events_on({ source, filter?, every?, at?, action }); cancel with events_off({ id }); see subscriptions with events_list(). An action is { type: "prompt", prompt }, { type: "run_code", body } or { type: "notify", message }. A filter matches event fields: a string is a case-insensitive substring, anything else must be equal.',
  '',
  ...registry.list().flatMap((source) => {
    const fields = Object.entries(source.fields).map(([name, spec]) => `${name} (${spec.type}: ${spec.description})`);
    return [`- ${source.name}: ${source.description}${fields.length > 0 ? ` Fields: ${fields.join('; ')}.` : ''}`, `  e.g. ${source.example}`];
  }),
].join('\n');

export const eventTools = (bus, registry, { owner = () => null, ticker = null } = {}) => [
  defineTool('events_on', 'Subscribe to an event source (see the Event sources section for each source, its fields and an example). An action is { type: "prompt", prompt }, { type: "run_code", body } or { type: "notify", message }.', { source: { type: 'string' }, filter: { type: 'object' }, every: { type: 'string' }, at: { type: 'string' }, daily: { type: 'string' }, after: { type: 'string' }, action: { type: 'object' }, id: { type: 'string' } }, ['source', 'action'], async ({ source, ...rest }) => {
    if (!registry.has(source)) throw new Error(`unknown source "${source}"; registered sources: ${registry.names().join(', ')}`);
    return bus.on({ source, ...rest, session: owner() });
  }),
  defineTool('events_sources', 'List the event sources registered now, with their fields and an example.', {}, [], async () => registry.list().map(({ name, description, fields, example }) => ({ name, description, fields, example })), { idempotent: true }),
  defineTool('events_off', 'Cancel an event subscription by id. This is the only way a subscription is removed, apart from a one-time timer that has fired.', { id: { type: 'string' } }, ['id'], async ({ id }) => ({ removed: await bus.off(id) }), { idempotent: true }),
  defineTool('events_list', 'List the event subscriptions with their source, action, fire count, next time and armed (a timer is armed while it has a next time; an idle subscription is armed until it fires). The list is read from the saved file. ticker says which window runs the clock for it: this-window, another-window (this window is queued behind it) or stopped (no clock is running, so nothing fires).', {}, [], async () => {
    const rows = await bus.list();
    return ticker === null ? rows : rows.map((row) => ({ ...row, ticker: ticker() }));
  }, { idempotent: true }),
];
