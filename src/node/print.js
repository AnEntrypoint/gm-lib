import { runGmHeadless } from '../core/headless.js';

export const runNodePrint = async ({ host, prompt, settings, resume = null, sessionId = null, trace = false, permissionMode, stdout = process.stdout, stderr = process.stderr }) => {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  try {
    const result = await runGmHeadless({ host, prompt, settings, resume, sessionId, trace, onTrace: (line) => stderr.write(`${line}\n`), permissionMode, signal: controller.signal });
    stdout.write(`${result.text}\n`);
    const { mode, ran, denied } = result.permissions;
    if (denied.length === 0) return { exitCode: 0, ...result };
    stderr.write(`gm: ${denied.length} of ${denied.length + ran} tool call${denied.length + ran === 1 ? ' was' : 's were'} denied in ${mode} mode, which cannot ask under -p: ${denied.join('; ')}. Pass --permission-mode yolo to allow them, or run gm without -p to be asked.\n`);
    return { exitCode: 77, ...result };
  } finally {
    process.off('SIGINT', onSignal);
  }
};
