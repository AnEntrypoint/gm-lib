import { runGmHeadless } from '../core/headless.js';

export const runNodePrint = async ({ host, prompt, settings, resume = null, sessionId = null, trace = false, permissionMode, stdout = process.stdout, stderr = process.stderr }) => {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  try {
    const result = await runGmHeadless({ host, prompt, settings, resume, sessionId, trace, permissionMode, signal: controller.signal });
    if (result.trace.length) stderr.write(`${result.trace.join('\n')}\n`);
    stdout.write(`${result.text}\n`);
    return { exitCode: 0, ...result };
  } finally {
    process.off('SIGINT', onSignal);
  }
};
