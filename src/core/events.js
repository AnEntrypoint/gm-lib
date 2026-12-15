import { defineTool } from './common.js';
import { matchesFilter } from './event-sources.js';

const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
const MIN_EVERY_MS = 1000;
const WINDOW_MS = 60000;
const ACTION_TYPES = ['prompt', 'run_code', 'notify'];
const SOURCE_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const DEFAULT_LIMITS = Object.freeze({ perSubscription: 10, global: 60, dedupeMs: 1000, logBytes: 1000000 });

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

export const createEventBus = ({ host, path, actions = {}, limits = {}, now = () => Date.now(), random = Math.random }) => {
  const config = { ...DEFAULT_LIMITS, ...limits };
  const subs = new Map();
  const globalFires = [];
  const subFires = new Map();
  const seen = new Map();
  let loaded = null;
  let serial = 0;
  let ticking = false;
  let lastActivity = now();
  const newId = () => {
    let id;
    do {
      serial += 1;
      id = `ev-${Date.now().toString(36)}-${serial.toString(36)}`;
    } while (subs.has(id));
    return id;
  };

  const save = () => host.fsOp({ op: 'write', path, content: `${JSON.stringify({ version: 1, subscriptions: [...subs.values()] }, null, 2)}\n` });
  const log = async (entry) => {
    const target = `${path}.log`;
    const info = await host.fsOp({ op: 'stat', path: target });
    if (info.exists && info.size >= config.logBytes) {
      await host.fsOp({ op: 'remove', path: `${target}.1`, force: true });
      await host.fsOp({ op: 'rename', from: target, to: `${target}.1` });
    }
    await host.fsOp({ op: 'write', path: target, append: true, content: `${JSON.stringify({ at: now(), ...entry })}\n` });
  };

  const load = () => {
    if (loaded === null) {
      loaded = (async () => {
        if (!(await host.fsOp({ op: 'exists', path })).exists) return;
        const { text } = await host.fsOp({ op: 'read', path });
        for (const sub of JSON.parse(text).subscriptions ?? []) subs.set(sub.id, sub.source === 'idle' ? sub : { ...sub, armed: sub.nextAt !== null });
      })();
    }
    return loaded;
  };

  const admitted = (sub, t) => {
    while (globalFires.length > 0 && t - globalFires[0] >= WINDOW_MS) globalFires.shift();
    const mine = (subFires.get(sub.id) ?? []).filter((at) => t - at < WINDOW_MS);
    subFires.set(sub.id, mine);
    return globalFires.length < config.global && mine.length < config.perSubscription;
  };

  const fire = async (sub, event, source) => {
    const t = now();
    const key = `${sub.id}|${JSON.stringify(event)}`;
    for (const [known, at] of seen) if (t - at >= config.dedupeMs) seen.delete(known);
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
    reload() {
      loaded = null;
      subs.clear();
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
      const subId = id ?? newId();
      if (subs.has(subId)) throw new TypeError(`a subscription named ${subId} already exists`);
      const firstAt = everyInMs !== null ? now() + everyInMs : dailyAt !== null ? nextDaily(dailyAt, now()) : atMs;
      const sub = { id: subId, source, session, filter, every: everyInMs, daily: dailyAt, after: idleMs, at: atMs, nextAt: source === 'idle' ? null : firstAt, armed: true, action, createdAt: now(), fired: 0, lastFiredAt: null };
      subs.set(subId, sub);
      await save();
      return { ...sub };
    },
    note: (entry) => log(entry),
    touch() {
      lastActivity = now();
      for (const sub of subs.values()) if (sub.source === 'idle') sub.armed = true;
    },
    async off(id) {
      await load();
      const removed = subs.delete(id);
      if (removed) await save();
      return removed;
    },
    async list() {
      await load();
      return [...subs.values()].map((sub) => ({ ...sub }));
    },
    async tick(time = now()) {
      if (ticking) return [];
      ticking = true;
      try {
        await load();
        const due = [...subs.values()].filter((sub) => (sub.source === 'timer' && sub.nextAt !== null && sub.nextAt <= time) || (sub.source === 'idle' && sub.armed && time - lastActivity >= sub.after));
        const fired = [];
        const failures = [];
        for (const sub of due) {
          const previous = sub.nextAt;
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
            if (sub.every === null && sub.daily === null && outcome === 'fired') subs.delete(sub.id);
            if (sub.every === null && sub.daily === null && outcome !== 'fired') {
              sub.nextAt = previous;
              sub.armed = true;
            }
          } catch (error) {
            failures.push(error);
            if (sub.source === 'timer' && sub.every === null && sub.daily === null) {
              sub.nextAt = previous;
              sub.armed = true;
            }
            await log({ kind: 'action-failed', sub: sub.id, source: sub.source, error: String(error?.message ?? error) }).catch(() => {});
          }
        }
        if (due.length > 0) await save();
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
      for (const sub of hit) if ((await fire(sub, event, source)) === 'fired') fired.push(sub.id);
      if (hit.length > 0) await save();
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
  'Subscribe with events_on({ source, filter?, every?, at?, action }); cancel with events_off({ id }); see subscriptions with events_list(). An action is { type: "prompt", prompt }, { type: "run_code", body } or { type: "notify", message }. A filter matches event fields: a string is a substring, anything else must be equal.',
  '',
  ...registry.list().flatMap((source) => {
    const fields = Object.entries(source.fields).map(([name, spec]) => `${name} (${spec.type}: ${spec.description})`);
    return [`- ${source.name}: ${source.description}${fields.length > 0 ? ` Fields: ${fields.join('; ')}.` : ''}`, `  e.g. ${source.example}`];
  }),
].join('\n');

export const eventTools = (bus, registry, { owner = () => null } = {}) => [
  defineTool('events_on', 'Subscribe to an event source (see the Event sources section for each source, its fields and an example). An action is { type: "prompt", prompt }, { type: "run_code", body } or { type: "notify", message }.', { source: { type: 'string' }, filter: { type: 'object' }, every: { type: 'string' }, at: { type: 'string' }, daily: { type: 'string' }, after: { type: 'string' }, action: { type: 'object' }, id: { type: 'string' } }, ['source', 'action'], async ({ source, ...rest }) => {
    if (!registry.has(source)) throw new Error(`unknown source "${source}"; registered sources: ${registry.names().join(', ')}`);
    return bus.on({ source, ...rest, session: owner() });
  }),
  defineTool('events_sources', 'List the event sources registered now, with their fields and an example.', {}, [], async () => registry.list().map(({ name, description, fields, example }) => ({ name, description, fields, example })), { idempotent: true }),
  defineTool('events_off', 'Cancel an event subscription by id.', { id: { type: 'string' } }, ['id'], async ({ id }) => ({ removed: await bus.off(id) }), { idempotent: true }),
  defineTool('events_list', 'List the event subscriptions with their source, action, fire count, next time and armed (a timer is armed while it has a next time; an idle subscription is armed until it fires).', {}, [], async () => bus.list(), { idempotent: true }),
];
