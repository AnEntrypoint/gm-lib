const LIMIT = 300;
const FILE_TOOLS = new Set(['write_file', 'edit_file']);

export const clip = (value, max = 240) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text.length > max ? text.slice(0, max) + '…' : text;
};

export const degenerate = (text) => {
  const tail = String(text ?? '').slice(-2000);
  const lines = tail.split('\n').map((line) => line.trim()).filter((line) => line.length >= 8);
  const last = lines.at(-1);
  if (last) {
    let run = 0;
    for (let i = lines.length - 1; i >= 0 && lines[i] === last; i--) run++;
    if (run >= 8) return true;
  }
  if (tail.length >= 400) {
    const probe = tail.slice(-40);
    let count = 0;
    for (let at = tail.indexOf(probe); at !== -1; at = tail.indexOf(probe, at + 1)) count++;
    if (count >= 6) return true;
  }
  return false;
};

const TIERS = [/opus/i, /\bpro\b|-pro(?![a-z])/i, /large/i, /sonnet/i, /gpt-5/i, /gpt-4/i, /flash/i, /haiku/i, /mini|small|lite/i];

const versionOf = (id) => (id.split('/').pop().match(/\d+(?:\.\d+)*/g) ?? []).flatMap((part) => part.split('.').map(Number));

const newer = (a, b) => {
  const x = versionOf(a);
  const y = versionOf(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

const usable = (id) => !id.includes(':') && !id.startsWith('~') && !/image|audio|embed|cyber|moderation/i.test(id);

export const rankModels = (ids) => {
  const tier = (id) => {
    const at = TIERS.findIndex((pattern) => pattern.test(id));
    return at === -1 ? TIERS.length : at;
  };
  const pool = ids.filter(usable);
  return [...(pool.length ? pool : ids)].sort((a, b) => tier(a) - tier(b) || newer(a, b) || a.localeCompare(b));
};

const entryOf = (event) => {
  switch (event.type) {
    case 'transport.start': return { kind: 'request', step: 'thinking', model: event.model };
    case 'transport.retry': return { kind: 'wait', step: 'waiting', seconds: Math.round((event.waitMs ?? 0) / 100) / 10, detail: clip(event.error, 200) };
    case 'transport.fallback': return { kind: 'fallback', step: 'thinking', from: event.from, to: event.to, detail: clip(event.reason, 160) };
    case 'transport.response': return { kind: 'response', status: event.status, model: event.model };
    case 'model.selected': return { kind: 'model', model: event.model, detail: event.reason ?? '' };
    case 'warning': return { kind: 'warning', detail: clip(event.text, 300) };
    case 'tool_start': return { kind: 'tool', id: event.id, name: event.name, detail: clip(event.input, 200), step: 'running ' + event.name };
    case 'tool_end': return { kind: 'tool-result', id: event.id, name: event.name, isError: event.isError === true, detail: clip(event.content, 300) };
    case 'turn_end': return { kind: 'turn', stopReason: event.stopReason, step: 'idle' };
    default: return null;
  }
};

export const createRunEvents = () => {
  const entries = [];
  const listeners = new Set();
  const inputs = new Map();
  let step = 'idle';
  let budget = null;

  const snapshot = () => ({ step, budget, entries: entries.slice() });
  const notify = () => {
    const view = snapshot();
    for (const fn of listeners) fn(view);
  };
  const push = (entry) => {
    entries.push({ at: Date.now(), ...entry });
    if (entries.length > LIMIT) entries.shift();
  };

  return {
    record(event) {
      if (event.type === 'tool_start') inputs.set(event.id, event.input);
      const entry = entryOf(event);
      if (entry) {
        const { step: next, ...rest } = entry;
        if (next) step = next;
        push(rest);
      }
      if (event.type === 'tool_end' && !event.isError && FILE_TOOLS.has(event.name)) {
        const path = inputs.get(event.id)?.path;
        if (path) push({ kind: 'file', name: event.name, path });
      }
      if (event.type === 'tool_end') inputs.delete(event.id);
      notify();
    },
    setBudget(next) {
      budget = next;
      notify();
    },
    snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
};

export const runEvents = createRunEvents();
