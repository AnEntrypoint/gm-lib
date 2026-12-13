const UNIT_MS = { s: 1000, m: 60000, h: 3600000 };
const MIN_EVERY_MS = 1000;

export const everyMs = (value) => {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < MIN_EVERY_MS) throw new TypeError(`every must be at least ${MIN_EVERY_MS} ms`);
    return value;
  }
  const match = /^(\d+)(s|m|h)$/.exec(String(value ?? '').trim());
  if (!match) throw new TypeError(`every must be a duration such as 30s, 10m or 2h; got "${value}"`);
  const ms = Number(match[1]) * UNIT_MS[match[2]];
  if (ms < MIN_EVERY_MS) throw new TypeError(`every must be at least ${MIN_EVERY_MS} ms`);
  return ms;
};

import { defineTool } from './common.js';

const newId = (random = Math.random) => `job-${Date.now().toString(36)}${random().toString(36).slice(2, 6)}`;

export const createScheduler = ({ host, path, deliver, now = () => Date.now(), random = Math.random }) => {
  const jobs = new Map();
  let loaded = null;

  const save = () => host.fsOp({ op: 'write', path, content: `${JSON.stringify({ version: 1, jobs: [...jobs.values()] }, null, 2)}\n` });

  const load = () => {
    if (loaded === null) {
      loaded = (async () => {
        if (!(await host.fsOp({ op: 'exists', path })).exists) return;
        const { text } = await host.fsOp({ op: 'read', path });
        for (const job of JSON.parse(text).jobs ?? []) jobs.set(job.id, job);
      })();
    }
    return loaded;
  };

  const fire = async (job, reason) => {
    job.fired += 1;
    job.lastFiredAt = now();
    await deliver(job.prompt, { job: job.id, reason });
  };

  return {
    path,
    load,
    async add({ every, event, prompt, id }) {
      await load();
      if (typeof prompt !== 'string' || prompt.trim() === '') throw new TypeError('prompt must be a non-empty string');
      if ((every === undefined) === (event === undefined)) throw new TypeError('give exactly one of every (a duration) or event ({ type, match })');
      if (event !== undefined && (typeof event !== 'object' || event === null || typeof event.type !== 'string' || event.type === '')) throw new TypeError('event must be { type, match? }');
      const intervalMs = every === undefined ? null : everyMs(every);
      const jobId = id ?? newId(random);
      if (jobs.has(jobId)) throw new TypeError(`a job named ${jobId} already exists`);
      const job = { id: jobId, prompt, every: intervalMs, event: event === undefined ? null : { type: event.type, match: event.match ?? null }, nextAt: intervalMs === null ? null : now() + intervalMs, createdAt: now(), fired: 0, lastFiredAt: null };
      jobs.set(job.id, job);
      await save();
      return job;
    },
    async remove(id) {
      await load();
      const removed = jobs.delete(id);
      if (removed) await save();
      return removed;
    },
    async list() {
      await load();
      return [...jobs.values()];
    },
    async tick(time = now()) {
      await load();
      const due = [...jobs.values()].filter((job) => job.every !== null && job.nextAt !== null && job.nextAt <= time);
      for (const job of due) {
        job.nextAt = time + job.every;
        await fire(job, 'interval');
      }
      if (due.length > 0) await save();
      return due.map((job) => job.id);
    },
    async emit({ type, value = '' }) {
      await load();
      const matched = [...jobs.values()].filter((job) => job.event !== null && job.event.type === type && (job.event.match === null || String(value).includes(job.event.match)));
      for (const job of matched) await fire(job, `event:${type}`);
      if (matched.length > 0) await save();
      return matched.map((job) => job.id);
    },
  };
};

export const scheduleTools = (scheduler) => [
  defineTool('schedule_add', 'Schedule a follow-up prompt. Give every (a duration such as 30s, 10m or 2h) for an interval, or event ({ type, match? }) for an event trigger. When it fires the prompt runs as a new turn.', { every: { type: 'string' }, event: { type: 'object' }, prompt: { type: 'string' }, id: { type: 'string' } }, ['prompt'], async (input) => scheduler.add(input)),
  defineTool('schedule_list', 'List the scheduled follow-ups with their next fire time and fire count.', {}, [], async () => scheduler.list(), { idempotent: true }),
  defineTool('schedule_remove', 'Remove a scheduled follow-up by id.', { id: { type: 'string' } }, ['id'], async ({ id }) => ({ removed: await scheduler.remove(id) }), { idempotent: true }),
];
