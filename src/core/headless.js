import { createGmSession } from './agent.js';
import { gmSettings } from './provider.js';

const summary = (event) => {
  if (event.type === 'model.selected') return `[model ${event.model}: ${event.reason}]`;
  if (event.type === 'transport.fallback') return `[model ${event.from} failed, trying ${event.to}]`;
  if (event.type !== 'tool_start') return null;
  const args = event.input ?? {};
  const detail = args.command ?? args.path ?? args.pattern ?? args.question ?? args.id ?? args.dir ?? args.body ?? '';
  return `[${event.name}${detail ? ` ${String(detail).replace(/\s+/g, ' ').slice(0, 100)}` : ''}]`;
};

export const runGmHeadless = async ({ host, prompt, settings = gmSettings(), resume = null, sessionId = null, signal, trace = false, onTrace = () => {}, permissionMode }) => {
  const lines = [];
  const session = await createGmSession({
    host,
    settings,
    resume,
    sessionId,
    interactive: false,
    ...(permissionMode ? { permissionMode } : {}),
    onEvent: (event) => {
      const line = summary(event);
      if (!line || !trace) return;
      lines.push(line);
      onTrace(line);
    },
  });
  const onAbort = () => session.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
    const text = await session.prompt(prompt);
    return { text, id: session.id, trace: lines, permissions: { mode: session.permissions.mode, ...session.permissions.tally() } };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    session.close();
  }
};
