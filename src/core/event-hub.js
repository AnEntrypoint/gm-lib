import { createEventBus, createSourceRegistry } from './events.js';
import { createGmSession } from './agent.js';
import { sessionDirOf } from './session.js';

const LATEST = '*';

export const followUpText = (sub, source) => `<scheduled-follow-up job="${sub.id}" reason="${source === 'timer' ? 'interval' : `event:${source}`}">\n${sub.action.prompt}\n</scheduled-follow-up>`;

export const createEventHub = ({ host, settings, sessionOptions = {}, openSession, wake, eventSources = [], path = `${sessionDirOf(host)}/events.json`, now = () => Date.now(), random, limits, intervalMs = 1000, keepOpen = false, onError } = {}) => {
  if (!host || typeof host.fsOp !== 'function') throw new TypeError('createEventHub needs a host with fsOp');
  const registry = createSourceRegistry([...(host.eventSources ?? []), ...eventSources]);
  const attached = new Set();
  const owned = new Map();
  const chains = new Map();
  const inflight = new Set();
  let timer = null;
  let waiting = false;
  let bus = null;

  const open = openSession ?? (async ({ sessionId }) => {
    if (!settings) throw new TypeError('createEventHub needs settings or an openSession function to wake a closed session');
    return createGmSession({ host, settings, hub: api, resume: sessionId ?? 'latest', ...sessionOptions });
  });

  const fail = (error, request) => {
    const message = String(error?.message ?? error);
    const noted = bus.note({ kind: 'wake-failed', sub: request.sub?.id ?? null, source: request.source, error: message }).catch(() => {});
    if (typeof onError === 'function') onError(error, request);
    else host.notify?.(`event wake failed: ${message}`);
    return noted;
  };

  const track = (promise, request) => {
    const entry = promise.catch((error) => fail(error, request)).finally(() => inflight.delete(entry));
    inflight.add(entry);
    return entry;
  };

  const serial = (key, work) => {
    const next = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    chains.set(key, next);
    next.catch(() => {}).finally(() => {
      if (chains.get(key) === next) chains.delete(key);
    });
    return next;
  };

  const attachedFor = (key) => [...attached].find((entry) => key === LATEST || entry.id() === key)?.handlers;

  const ensure = (key, request) => serial(key, async () => {
    const found = attachedFor(key);
    if (found) return { handlers: found, release: () => {} };
    const session = await open({ sessionId: key === LATEST ? null : key, hub: api, request });
    const handlers = attachedFor(session.id);
    if (!handlers) throw new Error('the session opened for an event did not attach to the hub; create it with createGmSession({ hub })');
    const entry = owned.get(session.id) ?? { session, refs: 0 };
    entry.refs += 1;
    owned.set(session.id, entry);
    return {
      handlers,
      release: () => {
        entry.refs -= 1;
        if (entry.refs === 0 && !keepOpen) {
          owned.delete(session.id);
          session.close();
        }
      },
    };
  });

  const deliver = async (request) => {
    const key = request.session ?? LATEST;
    if (typeof wake === 'function' && !attachedFor(key)) return wake({ ...request, open: () => open({ sessionId: request.session, hub: api, request }) });
    const { handlers, release } = await ensure(key, request);
    try {
      return await (request.kind === 'run_code' ? handlers.runCode(request.body) : handlers.prompt(request.text));
    } finally {
      release();
    }
  };

  const actions = {
    prompt: ({ sub, event, source }) => {
      const request = { kind: 'prompt', session: sub.session ?? null, sub, source, event, text: followUpText(sub, source) };
      track(deliver(request), request);
    },
    run_code: ({ sub, event, source }) => {
      const request = { kind: 'run_code', session: sub.session ?? null, sub, source, event, body: sub.action.body };
      track(deliver(request), request);
    },
    notify: ({ sub }) => {
      const handlers = attachedFor(sub.session ?? LATEST);
      if (handlers) handlers.notify(sub);
      else host.notify?.(sub.action.message);
    },
  };

  bus = createEventBus({ host, path, actions, limits, now, random });

  const api = {
    bus,
    registry,
    path,
    addSource: (definition) => registry.register(definition),
    removeSource: (name) => registry.unregister(name),
    attach(id, handlers) {
      const entry = { id, handlers };
      attached.add(entry);
      return () => attached.delete(entry);
    },
    sessionOpen: (id) => attachedFor(id) !== undefined,
    async emit(source, event = {}) {
      if (!registry.has(source)) throw new TypeError(`unknown event source "${source}"; registered sources: ${registry.names().join(', ')}`);
      return bus.emit(source, event);
    },
    tick: (time) => bus.tick(time),
    async start() {
      if (timer === null) {
        await bus.reload();
        waiting = false;
        timer = setInterval(() => {
          bus.tick().catch((error) => fail(error, { source: 'timer' }));
        }, intervalMs);
        timer.unref?.();
      }
      return bus.tick();
    },
    queued() {
      if (timer === null) waiting = true;
    },
    ticker: () => (timer !== null ? 'this-window' : waiting ? 'another-window' : 'stopped'),
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      waiting = false;
    },
    async idle() {
      while (inflight.size > 0) await Promise.all([...inflight]);
    },
    async close() {
      api.stop();
      await api.idle();
      for (const { session } of owned.values()) session.close();
      owned.clear();
    },
  };
  return api;
};
