import { homedir } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DESKTOP_MODES, runDesktop } from '../core/desktop-tool.js';
import { parseArgs } from './cli.js';
import { createNodeDesktop } from './freefall.js';
import { loadNodeSettings } from './settings.js';

const USAGE = `usage: gm desktop observe                 write the screen to a JPEG file and print its place, size and mode
       gm desktop act <line>...           run Freefall command lines, for example 'click 40 60' 'type "hello"'
       gm desktop run_task <task>         let Freefall's own model do a task
       gm desktop task_status <id>        wait for a task and print how it ended
       gm desktop tasks | stop
       gm desktop set_mode ${DESKTOP_MODES.join(' | ')}

options: --image <file> for observe and act (default ~/.gm/desktop.jpg), --mode <mode> for run_task, and --env-file, --model, --base-url as for gm`;

const VALUED = { '--image': 'image', '--mode': 'mode', '--env-file': 'envFile', '-m': 'model', '--model': 'model', '--base-url': 'baseUrl' };
const INPUT = {
  act: (words) => ({ lines: words }),
  run_task: (words) => ({ text: words.join(' ') }),
  task_status: ([id]) => ({ id: Number(id) }),
  set_mode: ([mode]) => ({ mode }),
};

export const runDesktopCommand = async (argv, { env = process.env, home = homedir(), stdout = process.stdout, stderr = process.stderr } = {}) => {
  let options;
  try {
    options = parseArgs(argv, { valued: VALUED, flags: {}, usage: USAGE });
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  const { words: [op, ...words], image: file, mode, envFile, model, baseUrl } = options;
  if (!['observe', 'tasks', 'stop'].includes(op) && !(Object.hasOwn(INPUT, op ?? '') && words.length > 0)) {
    stderr.write(`${USAGE}\n`);
    return 2;
  }
  const settings = () => loadNodeSettings({ env, envFile: envFile ?? env.GM_ENV_FILE, overrides: { ...(model ? { GM_DESKTOP_MODEL: model } : {}), ...(baseUrl ? { GM_BASE_URL: baseUrl } : {}) } });
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, interrupt);
  try {
    const { answer, jpeg } = await runDesktop(createNodeDesktop({ home, env, settings }), { op, mode, ...INPUT[op]?.(words) }, { signal: controller.signal });
    if (jpeg !== undefined) {
      const image = resolve(file ?? join(home, '.gm', 'desktop.jpg'));
      mkdirSync(dirname(image), { recursive: true });
      writeFileSync(image, Buffer.from(jpeg, 'base64'), { mode: 0o600 });
      answer.image = image;
    }
    stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    return 0;
  } catch (error) {
    stderr.write(`gm desktop: ${controller.signal.aborted ? 'stopped' : error.message}\n`);
    return controller.signal.aborted ? 130 : 1;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, interrupt);
  }
};
