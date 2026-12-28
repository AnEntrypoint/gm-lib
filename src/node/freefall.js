import { spawn } from 'node:child_process';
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
const OPEN = `open the Freefall app${process.platform === 'darwin' ? '' : ' (its previews for Windows and Linux connect only while they run a task of their own)'}`;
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
      } else if (Date.now() >= until) throw new Error(answer.offline ? NO_APP : ended ?? `Freefall did not start within ${startMs / 1000} s`);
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

export const createNodeDesktop = ({ home = homedir(), env = process.env, settings, startMs } = {}) => {
  const port = Number(env.FREEFALL_PORT || FREEFALL_PORT);
  const log = join(home, '.gm', `freefall-${port}.log`);
  const start = async () => {
    const { desktopModel, apiKey, ...provider } = settings();
    const model = desktopModel || provider.model;
    const planner = model === 'auto' ? null : freefallPlanner(resolveProvider({ ...provider, model }), apiKey);
    mkdirSync(dirname(log), { recursive: true });
    const output = openSync(log, 'w', 0o600);
    const child = spawn('freefall', freefallArgs({ port, planner: planner?.spec }), { env: { ...(planner && ROOM), ...env, ...planner?.env }, detached: true, stdio: ['ignore', output, output], windowsHide: true });
    closeSync(output);
    child.unref();
    return new Promise((resolve, reject) => {
      child.once('error', (error) => reject(new Error(error.code === 'ENOENT' ? NOT_INSTALLED : `Freefall did not start: ${error.message}`)));
      child.once('exit', (code, signal) => resolve(`Freefall ended with ${signal ?? `exit code ${code}`}: ${tailOf(log)}`));
    });
  };
  return createFreefall({ home, port, start, startMs });
};
