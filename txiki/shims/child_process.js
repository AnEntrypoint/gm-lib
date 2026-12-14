import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';
import { existsSync } from './fs.js';

const SIGNALS = { 1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL', 13: 'SIGPIPE', 14: 'SIGALRM', 15: 'SIGTERM' };
const WINDOWS = tjsSync.platform === 'windows';
const EMBEDDED_BIN = /[\\/]__gm__[\\/]bin[\\/]gm\.js$/;

const modeOf = (stdio, index) => {
  const value = Array.isArray(stdio) ? stdio[index] : stdio ?? 'pipe';
  if (value === undefined || value === 'pipe') return 'pipe';
  if (value === 'inherit') return 'inherit';
  if (value === 'ignore' || value === null) return 'ignore';
  if (Number.isInteger(value)) return value;
  throw new Error(`unsupported stdio option ${String(value)}`);
};

const syncModeOf = (stdio, index) => {
  const mode = modeOf(stdio, index);
  if (typeof mode === 'number') throw new Error('spawnSync does not take stdio file descriptors in the txiki build');
  return mode;
};

const launch = (command, args, options) => {
  const program = String(command);
  const rest = program === tjs.exePath && EMBEDDED_BIN.test(String(args[0])) ? args.slice(1) : args;
  return [program, ...rest.map(String)];
};

const resolveProgram = (argv, options) => {
  if (!WINDOWS || /[\\/]/.test(argv[0])) return argv;
  const env = options.env ?? globalThis.process.env;
  const dirs = String(env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of ['.exe', '.cmd', '.bat', '']) {
      const candidate = `${dir}\\${argv[0]}${ext}`;
      if (existsSync(candidate)) return [candidate, ...argv.slice(1)];
    }
  }
  return argv;
};

class Readable extends EventEmitter {
  #queue = [];
  #flowing = false;
  #ended = false;
  #delivered = false;
  destroyed = false;
  #reader;

  constructor(stream) {
    super();
    this.#reader = stream.getReader();
    this.#pump();
  }

  async #pump() {
    try {
      for (;;) {
        const { done, value } = await this.#reader.read();
        if (done || this.destroyed) break;
        this.#queue.push(Buffer.from(value));
        this.#drain();
      }
    } catch (error) {
      if (!this.destroyed) this.emit('error', error);
    }
    this.#ended = true;
    this.#drain();
  }

  #drain() {
    if (!this.#flowing || this.destroyed) return;
    while (this.#queue.length > 0) this.emit('data', this.#queue.shift());
    if (this.#ended && !this.#delivered) {
      this.#delivered = true;
      this.emit('end');
      this.emit('close');
    }
  }

  setEncoding() {
    return this;
  }

  onListener(name) {
    if (name !== 'data') return;
    this.#flowing = true;
    queueMicrotask(() => this.#drain());
  }

  get finished() {
    return this.#delivered || this.destroyed || (this.#ended && !this.#flowing);
  }

  destroy() {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.#reader.cancel().catch(() => {});
    this.emit('close');
    return this;
  }
}

class Writable extends EventEmitter {
  #writer;

  constructor(stream) {
    super();
    this.#writer = stream.getWriter();
    this.#writer.closed.catch((error) => this.emit('error', error));
  }

  write(data) {
    this.#writer.write(typeof data === 'string' ? new TextEncoder().encode(data) : data).catch((error) => this.emit('error', error));
    return true;
  }

  end(data) {
    if (data !== undefined) this.write(data);
    this.#writer.close().catch((error) => this.emit('error', error));
  }

  destroy() {
    this.#writer.abort().catch(() => {});
  }
}

class ChildProcess extends EventEmitter {
  exitCode = null;
  signalCode = null;
  pid = undefined;
  stdin = null;
  stdout = null;
  stderr = null;
  #proc;

  constructor(command, args, options = {}) {
    super();
    const stdio = options.stdio;
    const modes = [0, 1, 2].map((index) => modeOf(stdio, index));
    let argv;
    try {
      argv = resolveProgram(launch(command, args, options), options);
      this.#proc = tjs.spawn(argv, {
        ...(options.cwd ? { cwd: String(options.cwd) } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.detached ? { detached: true } : {}),
        stdin: modes[0],
        stdout: modes[1],
        stderr: modes[2],
      });
    } catch (error) {
      const failure = Object.assign(new Error(`spawn ${command} ${error?.code ?? 'ENOENT'}`), { code: error?.code ?? 'ENOENT', syscall: `spawn ${command}`, path: String(command), spawnargs: args });
      setTimeout(() => {
        this.emit('error', failure);
        this.emit('close', -2, null);
      }, 0);
      return;
    }
    this.pid = this.#proc.pid;
    if (this.#proc.stdin) this.stdin = new Writable(this.#proc.stdin);
    if (this.#proc.stdout) this.stdout = new Readable(this.#proc.stdout);
    if (this.#proc.stderr) this.stderr = new Readable(this.#proc.stderr);
    this.#proc.wait().then(({ exit_status: status, term_signal: signal }) => {
      this.exitCode = signal ? null : status;
      this.signalCode = signal ?? null;
      this.emit('exit', this.exitCode, this.signalCode);
      this.#closeWhenDrained();
    });
  }

  #closeWhenDrained() {
    const streams = [this.stdout, this.stderr].filter(Boolean);
    const check = () => {
      if (streams.every((stream) => stream.finished)) {
        this.emit('close', this.exitCode, this.signalCode);
        return true;
      }
      return false;
    };
    if (check()) return;
    const poll = setInterval(() => {
      if (check()) clearInterval(poll);
    }, 5);
  }

  kill(signal = 'SIGTERM') {
    if (!this.#proc || this.exitCode !== null || this.signalCode !== null) return false;
    try {
      this.#proc.kill(signal);
      return true;
    } catch {
      return false;
    }
  }

  ref() {}

  unref() {}
}

export const spawn = (command, args = [], options = {}) => {
  if (!Array.isArray(args)) return new ChildProcess(command, [], args);
  return new ChildProcess(command, args, options);
};

const textOf = (bytes, encoding) => (encoding && encoding !== 'buffer' ? Buffer.from(bytes).toString(encoding) : Buffer.from(bytes));

export const spawnSync = (command, args = [], options = {}) => {
  if (!Array.isArray(args)) return spawnSync(command, [], args);
  const stdio = options.stdio;
  const argv = resolveProgram(launch(command, args, options), options);
  const raw = tjsSync.spawn(argv, {
    ...(options.cwd ? { cwd: String(options.cwd) } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.detached ? { detached: true } : {}),
    ...(options.input !== undefined ? { input: typeof options.input === 'string' ? new TextEncoder().encode(options.input) : options.input } : {}),
    ...(options.timeout ? { timeout: options.timeout } : {}),
    ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    stdin: syncModeOf(stdio, 0),
    stdout: syncModeOf(stdio, 1),
    stderr: syncModeOf(stdio, 2),
  });
  if (raw.error) {
    const error = Object.assign(new Error(`spawnSync ${command} ${raw.error}`), { code: raw.error, errno: raw.error, syscall: `spawnSync ${command}`, path: String(command), spawnargs: args });
    return { pid: 0, status: null, signal: null, stdout: textOf(new Uint8Array(0), options.encoding), stderr: textOf(new Uint8Array(0), options.encoding), output: null, error };
  }
  const signal = raw.signal ? SIGNALS[raw.signal] ?? String(raw.signal) : null;
  const stdout = textOf(raw.stdout, options.encoding);
  const stderr = textOf(raw.stderr, options.encoding);
  const result = { pid: raw.pid, status: signal ? null : raw.status, signal, stdout, stderr, output: [null, stdout, stderr] };
  if (raw.timedOut) result.error = Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`), { code: 'ETIMEDOUT' });
  return result;
};

export const execFileSync = (command, args = [], options = {}) => {
  if (!Array.isArray(args)) return execFileSync(command, [], args);
  const result = spawnSync(command, args, { ...options, stdio: options.stdio ?? ['pipe', 'pipe', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(`Command failed: ${command} ${args.join(' ')}`);
    Object.assign(error, { status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr });
    throw error;
  }
  return result.stdout;
};

export const execSync = (command, options = {}) => execFileSync(WINDOWS ? 'cmd' : 'sh', WINDOWS ? ['/d', '/s', '/c', command] : ['-c', command], options);

export default { spawn, spawnSync, execFileSync, execSync };
