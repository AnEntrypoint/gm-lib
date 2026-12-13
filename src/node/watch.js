import { createEventHub } from '../core/event-hub.js';

export const runEventsWatch = async ({ host, settings, once = false, intervalMs, stdout, stderr, signal }) => {
  const hub = createEventHub({ host, settings, intervalMs, sessionOptions: { interactive: false }, onError: (error, request) => stderr.write(`gm events: wake for ${request.sub?.id ?? request.source} failed: ${error?.message ?? error}\n`) });
  const count = (await hub.bus.list()).length;
  stdout.write(`gm events: watching ${hub.path} (${count} subscription${count === 1 ? '' : 's'})\n`);
  const fired = await hub.start();
  if (once) {
    await hub.idle();
    await hub.close();
    stdout.write(`gm events: ${fired.length} fired\n`);
    return 0;
  }
  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
    signal?.addEventListener('abort', resolve, { once: true });
  });
  await hub.close();
  return 0;
};
