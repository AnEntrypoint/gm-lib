import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolveProvider } from '../core/provider.js';

export { DESKTOP_MODES, DESKTOP_TOOL, runDesktop } from '../core/desktop-tool.js';

export const FREEFALL_PORT = 8765;
const START_MS = 120000;
const CLIENT_MS = 15000;
const ENDED_MS = 5000;
const POLL_MS = 250;
const MAX_ANSWER_BYTES = 16 * 2 ** 20;
const STARTING = new Set(['observe', 'act', 'run_task', 'set_mode']);
const NOT_RUNNING = 'Freefall is not running';
const STAY = 'thebird\'s `node scripts/freefall.mjs` (https://github.com/AnEntrypoint/thebird-almostnode) installs a freefall and freefall-linux that can';
const HOW = { win32: ' (its Windows preview connects only while it runs a task of its own)', linux: ` (on Linux: \`freefall serve\` and \`freefall-linux --stay\`; ${STAY})` };
const OPEN = `open the Freefall app${HOW[process.platform] ?? ''}`;
const FAULTS = [
  [/unknown argument serve/, `The freefall on PATH is Freefall's AppImage, which has no serve command and cannot stay connected: put another first on PATH. ${STAY} run`],
  [/unknown argument --stay/, `The freefall-linux on PATH has no --stay, so it cannot stay connected. ${STAY} run`],
];
const NO_APP = `Freefall is running, but no app is connected to it: ${OPEN}`;
const ROOM = { FREEFALL_MAX_TOKENS: '8000', FREEFALL_MAX_TURNS: '25' };
const VENDORS = { 'openrouter.ai': 'openrouter', 'api.deepseek.com': 'deepseek' };

export const NOT_INSTALLED = `There is no freefall command on this computer: ${OPEN}, or install it from https://github.com/walidboulanouar/freefall`;

export const freefallPlanner = ({ endpoint, protocol, model }, apiKey) => {
  const vendor = protocol === 'anthropic-messages' ? 'anthropic' : VENDORS[new URL(endpoint).hostname] ?? 'openai-compatible';
  const name = vendor.toUpperCase().replaceAll('-', '_');
  return { spec: `${vendor}:${model}`, env: { [`FREEFALL_${name}_BASE_URL`]: endpoint.replace(/\/(chat\/completions|messages)$/, ''), [`${name}_API_KEY`]: apiKey ?? '' } };
};

export const freefallArgs = ({ port = FREEFALL_PORT, planner, decider }) => ['serve', '--host', '127.0.0.1', '--port', String(port), '--only-named-hosted', ...(planner ? ['--app-provider', planner] : []), ...(decider ? ['--decider', decider] : [])];

const brainUrl = (port) => `ws://127.0.0.1:${port}/v1/session`;

export const freefallClientArgs = ({ port = FREEFALL_PORT, app } = {}) => ['--brain', brainUrl(port), '--stay', ...(app ? ['--mode', 'background', '--private', app] : [])];

const tokenIn = (file) => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
};

const endpointOf = (home, port) => {
  const path = join(home, '.freefall', `control-${port}`);
  if (process.platform !== 'win32') return { path: `${path}.sock`, token: tokenIn(`${path}.token`) };
  return { host: '127.0.0.1', ...JSON.parse(readFileSync(`${path}.json`, 'utf8')) };
};

const exchange = async (home, port, request, signal) => {
  const { token, ...address } = endpointOf(home, port);
  const socket = connect({ ...address, signal });
  socket.end(`${JSON.stringify({ ...request, token })}\n`);
  const chunks = [];
  let size = 0;
  for await (const chunk of socket) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new Error(`Freefall answered with more than ${MAX_ANSWER_BYTES} bytes`);
    chunks.push(chunk);
  }
  if (size === 0) throw new Error('Freefall ended before it answered');
  return JSON.parse(Buffer.concat(chunks).toString());
};

const aborted = (signal) => new Promise((resolve, reject) => {
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
});

export const createFreefall = ({ home = homedir(), port = FREEFALL_PORT, start = null, startMs = START_MS, clientMs = CLIENT_MS } = {}) => {
  const ask = async (request, signal) => {
    let answer;
    try {
      answer = await exchange(home, port, request, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) return { absent: true };
      throw error;
    }
    if (answer.error === 'unauthorized') return { absent: true };
    if (answer.error !== undefined) throw new Error(`Freefall: ${answer.error}`);
    return answer;
  };
  const connected = async () => {
    let until = Infinity;
    let started = false;
    let running = false;
    let ended = null;
    let failed = null;
    for (;;) {
      if (failed) throw failed;
      const answer = await ask({ op: 'tasks' });
      if (Object.hasOwn(answer, 'value')) {
        await ask({ op: 'observe' });
        return;
      }
      if (answer.offline && !running) {
        running = true;
        until = Math.min(until, Date.now() + clientMs);
      }
      if (answer.absent && !started && !running) {
        if (!start) throw new Error(`${NOT_RUNNING}: ${OPEN}`);
        started = true;
        until = Date.now() + startMs;
        start().then((reason) => {
          ended = reason;
          until = Math.min(until, Date.now() + Math.min(clientMs, ENDED_MS));
        }, (error) => {
          failed = error;
        });
      } else if (Date.now() >= until) throw new Error(ended ?? (answer.offline ? NO_APP : `Freefall did not start within ${startMs / 1000} s`));
      await sleep(POLL_MS);
    }
  };
  let connecting = null;
  return async (op, args = {}, { signal } = {}) => {
    signal?.throwIfAborted();
    let answer = await ask({ ...args, op }, signal);
    if (answer.absent && !STARTING.has(op)) throw new Error(NOT_RUNNING);
    if (!Object.hasOwn(answer, 'value')) {
      connecting ??= connected().finally(() => {
        connecting = null;
      });
      await Promise.race([connecting, aborted(signal)]);
      answer = await ask({ ...args, op }, signal);
      if (!Object.hasOwn(answer, 'value')) throw new Error(NO_APP);
    }
    return answer.value;
  };
};

const tailOf = (path) => readFileSync(path, 'utf8').trim().split('\n').slice(-3).join('\n');

const listening = async (home, port) => {
  try {
    await exchange(home, port, { op: 'tasks' });
    return true;
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    return false;
  }
};

export const createNodeDesktop = ({ home = homedir(), env = process.env, settings, startMs, platform = process.platform } = {}) => {
  const port = Number(env.FREEFALL_PORT || FREEFALL_PORT);
  const log = join(home, '.gm', `freefall-${port}.log`);
  const launch = (name, command, args, childEnv, output, missing) => {
    const child = spawn(command, args, { env: childEnv, detached: true, stdio: ['ignore', output, output], windowsHide: true });
    child.unref();
    return new Promise((resolve, reject) => {
      child.once('error', (error) => reject(new Error(error.code === 'ENOENT' ? missing : `${name} did not start: ${error.message}`)));
      child.once('exit', (code, signal) => {
        const said = tailOf(log);
        resolve(`${FAULTS.find(([sign]) => sign.test(said))?.[1] ?? `${name} ended with ${signal ?? `exit code ${code}`}`}: ${said}`);
      });
    });
  };
  const start = async () => {
    const { desktopModel, apiKey, ...provider } = settings();
    const model = desktopModel || provider.model;
    const planner = model === 'auto' ? null : freefallPlanner(resolveProvider({ ...provider, model }), apiKey);
    const { FREEFALL_OWNER_TOKEN, FREEFALL_OWNER_BRAIN, ...inherited } = env;
    const stays = platform === 'linux';
    const owner = stays ? { FREEFALL_OWNER_TOKEN: randomBytes(32).toString('hex') } : {};
    mkdirSync(dirname(log), { recursive: true });
    const output = openSync(log, 'w', 0o600);
    try {
      const brain = launch('Freefall', 'freefall', freefallArgs({ port, planner: planner?.spec }), { ...(planner && ROOM), ...inherited, ...planner?.env, ...owner }, output, NOT_INSTALLED);
      if (!stays) return brain;
      let over = false;
      brain.then(() => {
        over = true;
      }, () => {
        over = true;
      });
      while (!over && !(await listening(home, port))) await sleep(POLL_MS);
      if (over) return brain;
      const client = launch('Freefall\'s client', 'freefall-linux', freefallClientArgs({ port, app: env.GM_DESKTOP_APP }), { ...inherited, ...owner, FREEFALL_OWNER_BRAIN: brainUrl(port) }, output, `There is no freefall-linux command on this computer, so nothing can show its screen. ${STAY} run.`);
      return Promise.race([brain, client]);
    } finally {
      closeSync(output);
    }
  };
  return createFreefall({ home, port, start, startMs });
};
