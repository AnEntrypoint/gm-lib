const status = { state: 'idle', model: null, exitCode: null, cols: null, rows: null, turns: 0, updatedAt: null };
const listeners = new Set();

export const publishGmStatus = (patch) => {
  Object.assign(status, patch, { updatedAt: new Date().toISOString() });
  const snapshot = { ...status };
  for (const listener of listeners) listener(snapshot);
};

export const gmStatus = () => ({ ...status });

export const onGmStatus = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const gmStatusText = (value) => {
  if (value.state === 'running') return `gm: ${value.activity ?? 'working'}, model ${value.model ?? 'default'}`;
  if (value.state === 'idle' && value.model) return `gm: ready, model ${value.model}`;
  const lastExit = value.exitCode ?? null;
  return lastExit === null ? 'gm: idle' : `gm: idle (last exit ${lastExit})`;
};
