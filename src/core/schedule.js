import { defineTool } from './common.js';
import { createEventBus } from './events.js';

const toJob = (sub) => ({
  id: sub.id,
  prompt: sub.action.prompt,
  every: sub.every,
  event: sub.source === 'timer' ? null : { type: sub.source, match: sub.filter?.value ?? null },
  nextAt: sub.nextAt,
  createdAt: sub.createdAt,
  fired: sub.fired,
  lastFiredAt: sub.lastFiredAt,
});

export const createScheduler = ({ bus, host, path, deliver, now, random, owner = () => null }) => {
  const store = bus ?? createEventBus({ host, path, actions: { prompt: ({ sub, source }) => deliver(sub.action.prompt, { job: sub.id, reason: source === 'timer' ? 'interval' : `event:${source}` }) }, now, random });
  return {
    path: store.path,
    load: () => store.load(),
    async add({ every, event, prompt, id }) {
      if (typeof prompt !== 'string' || prompt.trim() === '') throw new TypeError('prompt must be a non-empty string');
      if ((every === undefined) === (event === undefined)) throw new TypeError('give exactly one of every (a duration) or event ({ type, match })');
      if (event !== undefined && (typeof event !== 'object' || event === null || typeof event.type !== 'string' || event.type === '')) throw new TypeError('event must be { type, match? }');
      const sub = await store.on({ id, session: owner(), source: event === undefined ? 'timer' : event.type, every, filter: event?.match ? { value: event.match } : null, action: { type: 'prompt', prompt } });
      return toJob(sub);
    },
    remove: (id) => store.off(id),
    async list() {
      return (await store.list()).filter((sub) => sub.action.type === 'prompt').map(toJob);
    },
    tick: (time) => store.tick(time),
    emit: ({ type, value = '' }) => store.emit(type, { value }),
  };
};

export const scheduleTools = (scheduler) => [
  defineTool('schedule_add', 'Schedule a follow-up prompt. Give every (a duration such as 30s, 10m, 2h, 7d or 2w) for an interval, or event ({ type, match? }) for an event trigger. When it fires the prompt runs as a new turn.', { every: { type: 'string' }, event: { type: 'object' }, prompt: { type: 'string' }, id: { type: 'string' } }, ['prompt'], async (input) => scheduler.add(input)),
  defineTool('schedule_list', 'List the scheduled follow-ups with their next fire time and fire count.', {}, [], async () => scheduler.list(), { idempotent: true }),
  defineTool('schedule_remove', 'Remove a scheduled follow-up by id.', { id: { type: 'string' } }, ['id'], async ({ id }) => ({ removed: await scheduler.remove(id) }), { idempotent: true }),
];
